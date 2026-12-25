//! Sender logos: the BIMI record's text and the SVG inside a mark certificate that chains to a pinned root, with the API's crates.

use std::io::Read;
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use hickory_resolver::TokioResolver;
use hickory_resolver::proto::rr::RData;
use rustls_pki_types::pem::PemObject;
use rustls_pki_types::{CertificateDer, ServerName, TrustAnchor, UnixTime};
use serde::Deserialize;
use webpki::{EndEntityCert, KeyUsage};
use x509_parser::asn1_rs::{Any, Class, FromDer, Tag};

use crate::Outcome;

/// id-kp-BIMI (RFC 9495 registry), required on the mark certificate itself.
const BIMI_EKU: &[u8] = &[0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x1f];
/// id-pe-logotype (RFC 9399), which carries the gzipped SVG.
const LOGOTYPE_OID: &str = "1.3.6.1.5.5.7.1.12";
const SVG_DATA_PREFIX: &[u8] = b"data:image/svg+xml;base64,";
const MAX_SVG_BYTES: u64 = 64 * 1024;
const LOGO_PIXELS: u32 = 96;
const WEBP_QUALITY: f32 = 80.0;
/// DigiCert, GlobalSign and SSL.com mark roots, the file the API pins.
const ROOTS: &[u8] = include_bytes!("mark-roots.crt");

/// The TXT records of a name as a JSON list, empty when there are none or the lookup failed.
pub fn txt(name: &[u8]) -> Outcome {
    let name = std::str::from_utf8(name).map_err(|_| "not a name")?;
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(|_| "no runtime")?;
    let records = runtime.block_on(lookup(name)).unwrap_or_default();
    serde_json::to_vec(&records).map_err(|_| "encoding failed".into())
}

async fn lookup(name: &str) -> Option<Vec<String>> {
    let mut builder = TokioResolver::builder_tokio().ok()?;
    builder.options_mut().timeout = Duration::from_secs(3);
    builder.options_mut().attempts = 1;
    let answer = builder.build().ok()?.txt_lookup(name).await.ok()?;
    let text = |record: &RData| match record {
        RData::TXT(txt) => Some(txt.txt_data.iter().map(|part| String::from_utf8_lossy(part)).collect::<String>()),
        _ => None,
    };
    Some(answer.answers().iter().filter_map(|record| text(&record.data)).collect())
}

#[derive(Deserialize)]
struct Mark {
    domain: String,
    pem: String,
    /// Seconds since 1970.
    now: u64,
}

/// The logo as a small WebP `data:` URL.
pub fn logo(input: &[u8]) -> Outcome {
    let mark: Mark = serde_json::from_slice(input).map_err(|_| "malformed input")?;
    let svg = verified_logo(mark.pem.as_bytes(), &mark.domain, UnixTime::since_unix_epoch(Duration::from_secs(mark.now))).ok_or("not a verified mark")?;
    rasterize(&svg).map(String::into_bytes).ok_or_else(|| "not a drawable logo".into())
}

fn pem_certificates(pem: &[u8]) -> Vec<CertificateDer<'static>> {
    CertificateDer::pem_slice_iter(pem).filter_map(Result::ok).collect()
}

/// The SVG inside a mark certificate for `domain` that chains to a pinned root at `now`.
fn verified_logo(pem: &[u8], domain: &str, now: UnixTime) -> Option<Vec<u8>> {
    let roots = pem_certificates(ROOTS);
    let anchors: Vec<TrustAnchor<'_>> = roots.iter().filter_map(|root| webpki::anchor_from_trusted_cert(root).ok()).collect();
    let certificates = pem_certificates(pem);
    let (leaf, intermediates) = certificates.split_first()?;
    let end_entity = EndEntityCert::try_from(leaf).ok()?;
    // Mark intermediates may omit the EKU, so the chain allows that and the leaf is checked below.
    let usage = KeyUsage::required_if_present(BIMI_EKU);
    end_entity.verify_for_usage(webpki::ALL_VERIFICATION_ALGS, &anchors, intermediates, now, usage, None, None).ok()?;
    end_entity.verify_is_valid_for_subject_name(&ServerName::try_from(domain).ok()?).ok()?;
    let (_, parsed) = x509_parser::parse_x509_certificate(leaf).ok()?;
    let eku = parsed.extended_key_usage().ok()??;
    if !eku.value.other.iter().any(|oid| oid.as_bytes() == BIMI_EKU) {
        return None;
    }
    let extension = parsed.iter_extensions().find(|extension| extension.oid.to_id_string() == LOGOTYPE_OID)?;
    let compressed = STANDARD.decode(find_logo(extension.value, 0)?).ok()?;
    let mut svg = Vec::new();
    flate2::read::GzDecoder::new(compressed.as_slice()).take(MAX_SVG_BYTES + 1).read_to_end(&mut svg).ok()?;
    (svg.len() as u64 <= MAX_SVG_BYTES).then_some(svg)
}

/// The first SVG data URL anywhere in the logotype extension's DER.
fn find_logo(mut input: &[u8], depth: u8) -> Option<&[u8]> {
    while !input.is_empty() {
        let (rest, any) = Any::from_der(input).ok()?;
        if any.header.is_constructed() {
            if depth < 12
                && let Some(found) = find_logo(any.data, depth + 1)
            {
                return Some(found);
            }
        } else if any.header.class() == Class::Universal
            && any.header.tag() == Tag::Ia5String
            && let Some(data) = any.data.strip_prefix(SVG_DATA_PREFIX)
        {
            return Some(data);
        }
        input = rest;
    }
    None
}

/// Renders the SVG square, never loading the files or images it might name.
fn rasterize(svg: &[u8]) -> Option<String> {
    use resvg::{tiny_skia, usvg};
    let resolvers = usvg::Resolvers {
        image_href: usvg::ImageHrefResolver { resolve_data: Box::new(|_, _, _, _| None), resolve_string: Box::new(|_, _, _| None) },
    };
    let tree = usvg::Tree::from_data(svg, &usvg::Options::default(), &resolvers).ok()?;
    let scale = LOGO_PIXELS as f32 / tree.size().width().max(tree.size().height());
    let mut pixmap = tiny_skia::Pixmap::new(LOGO_PIXELS, LOGO_PIXELS)?;
    resvg::render(&tree, tiny_skia::Transform::from_scale(scale, scale), &mut pixmap.as_mut());
    let straight = |pixel: &tiny_skia::PremultipliedColorU8| {
        let color = pixel.demultiply();
        [color.red(), color.green(), color.blue(), color.alpha()]
    };
    let pixels: Vec<u8> = pixmap.pixels().iter().flat_map(straight).collect();
    let encoded = webp::Encoder::from_rgba(&pixels, LOGO_PIXELS, LOGO_PIXELS).encode_simple(false, WEBP_QUALITY).ok()?;
    Some(format!("data:image/webp;base64,{}", STANDARD.encode(&*encoded)))
}

#[cfg(test)]
mod tests {
    use super::*;

    const WISE: &str = include_str!("../fixtures/mark/test-wise.com.crt");
    /// 2027-01-01, inside the fixture's validity (2026-07-01 to 2027-07-30).
    const VALID: u64 = 1_798_761_600;

    fn ask(domain: &str, pem: &str, now: u64) -> Outcome {
        logo(serde_json::json!({ "domain": domain, "pem": pem, "now": now }).to_string().as_bytes())
    }

    #[test]
    fn a_pinned_mark_certificate_yields_its_logo() {
        let answer = String::from_utf8(ask("wise.com", WISE, VALID).unwrap()).unwrap();
        assert!(answer.starts_with("data:image/webp;base64,") && answer.len() < 16 * 1024);
    }

    #[test]
    fn another_domain_an_expired_chain_or_an_unpinned_root_yields_nothing() {
        assert!(ask("wise.example", WISE, VALID).is_err());
        assert!(ask("wise.com", WISE, 1_830_297_600).is_err());
        let leaf = WISE.split_inclusive("-----END CERTIFICATE-----").next().unwrap();
        assert!(ask("wise.com", leaf, VALID).is_err());
        assert!(ask("wise.com", std::str::from_utf8(ROOTS).unwrap(), VALID).is_err());
    }

    #[test]
    fn hostile_der_ends_the_walk() {
        assert_eq!(find_logo(&[0x30, 0x84, 0, 0, 0, 1], 0), None);
        assert_eq!(find_logo(&[0x30, 0x05, 0x16], 0), None);
        let mut nested = b"\x16\x1adata:image/svg+xml;base64,".to_vec();
        nested.splice(0..0, [0x30, nested.len() as u8]);
        assert_eq!(find_logo(&nested, 0), Some(&b""[..]));
    }
}
