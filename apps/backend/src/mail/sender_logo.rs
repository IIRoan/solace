//! `/api/mail/sender-logo`: a domain's BIMI logo, shown only when its mark certificate chains to a pinned mark root.

use std::io::Read;
use std::sync::LazyLock;
use std::time::Duration;

use axum::Json;
use axum::extract::State;
use axum::http::{HeaderMap, Method};
use base64::Engine;
use hickory_resolver::TokioResolver;
use hickory_resolver::proto::rr::RData;
use regex_lite::Regex;
use rustls_pki_types::{CertificateDer, ServerName, TrustAnchor, UnixTime};
use solace_api_types::mail::{MailSenderLogo, MailSenderLogoRequest};
use utoipa_axum::{router::OpenApiRouter, routes};
use webpki::{EndEntityCert, KeyUsage};
use x509_parser::pem::Pem;

use crate::auth::guard::RouteUser;
use crate::error::AppError;
use crate::http::extract::ValidJson;
use crate::http::rate_limit::{self, Limit};
use crate::http::zod;
use crate::integrations::safe_fetch::{SafeFetch, SafeRequest};
use crate::request_schema;
use crate::riftbound::cache::TtlCache;
use crate::state::AppState;

/// id-kp-BIMI (RFC 9495 registry), required on the mark certificate itself.
const BIMI_EKU: &[u8] = &[0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x1f];
const BIMI_EKU_OID: &str = "1.3.6.1.5.5.7.3.31";
/// id-pe-logotype (RFC 9399), which carries the gzipped SVG.
const LOGOTYPE_OID: &str = "1.3.6.1.5.5.7.1.12";
const SVG_DATA_PREFIX: &[u8] = b"data:image/svg+xml;base64,";
const MAX_CERT_BYTES: usize = 64 * 1024;
const MAX_SVG_BYTES: u64 = 64 * 1024;
const LOGO_PIXELS: u32 = 96;
const WEBP_QUALITY: f32 = 80.0;
/// The exact domain, then at most two parents, so a subdomain sender finds its organisation's record.
const MAX_LOOKUPS: usize = 3;
const CACHE_TTL: Duration = Duration::from_secs(24 * 60 * 60);
const CACHE_BYTES: usize = 4 << 20;
const LIMIT: Limit = Limit::per_minute(120);

static DOMAIN: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$"));
static CACHE: LazyLock<TtlCache<Option<String>>> =
    LazyLock::new(|| TtlCache::new(CACHE_TTL, CACHE_BYTES));
static RESOLVER: LazyLock<Option<TokioResolver>> = LazyLock::new(|| {
    let mut builder = TokioResolver::builder_tokio().ok()?;
    builder.options_mut().timeout = Duration::from_secs(3);
    builder.options_mut().attempts = 1;
    builder.build().ok()
});
/// DigiCert, GlobalSign and SSL.com mark roots (SSL.com also issues for Sectigo and Entrust), from each CA's site.
static ROOTS: LazyLock<Vec<CertificateDer<'static>>> =
    LazyLock::new(|| pem_certificates(include_bytes!("sender_logo/mark-roots.pem")));

#[allow(clippy::panic)]
fn pattern(source: &str) -> Regex {
    Regex::new(source).unwrap_or_else(|error| panic!("sender logo pattern: {error}"))
}

request_schema!(MailSenderLogoRequest => zod::object([
    ("domain", zod::string().min(4).max(253).regex(&DOMAIN)),
]).strict());

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new().routes(routes!(logo))
}

/// The client asks only after DMARC passed for exactly this domain; the domain is neither stored nor logged.
#[utoipa::path(post, path = "/api/mail/sender-logo", tag = "Mail", operation_id = "getMailSenderLogo", request_body = MailSenderLogoRequest, responses((status = 200, body = MailSenderLogo)))]
#[tracing::instrument(skip_all)]
pub async fn logo(
    user: RouteUser,
    State(state): State<AppState>,
    ValidJson(body): ValidJson<MailSenderLogoRequest>,
) -> Result<Json<MailSenderLogo>, AppError> {
    rate_limit::enforce("mail-sender-logo", &user.id, LIMIT)?;
    let logo = match CACHE.get(&body.domain) {
        Some(logo) => logo,
        None => {
            let logo = find(&state.safe_fetch, &body.domain).await;
            let weight = body.domain.len() + logo.as_ref().map_or(0, String::len);
            CACHE.insert(body.domain, weight, logo.clone());
            logo
        }
    };
    Ok(Json(MailSenderLogo { logo }))
}

async fn find(fetch: &SafeFetch, domain: &str) -> Option<String> {
    for candidate in candidates(domain) {
        let Some(record) = bimi_record(candidate).await else {
            continue;
        };
        let pem = fetch_certificate(fetch, &parse_record(&record)?).await?;
        let svg = verified_logo(&pem, candidate, UnixTime::now())?;
        return tokio::task::spawn_blocking(move || rasterize(&svg))
            .await
            .ok()
            .flatten();
    }
    None
}

fn candidates(domain: &str) -> impl Iterator<Item = &str> {
    std::iter::successors(Some(domain), |current| {
        current.split_once('.').map(|(_, parent)| parent)
    })
    .take_while(|candidate| candidate.contains('.'))
    .take(MAX_LOOKUPS)
}

/// One `v=BIMI1` TXT record at the selector, or none when there are zero or several.
async fn bimi_record(domain: &str) -> Option<String> {
    let lookup = RESOLVER
        .as_ref()?
        .txt_lookup(format!("default._bimi.{domain}."))
        .await
        .ok()?;
    let records: Vec<String> = lookup
        .answers()
        .iter()
        .filter_map(|record| match &record.data {
            RData::TXT(txt) => Some(
                txt.txt_data
                    .iter()
                    .map(|part| String::from_utf8_lossy(part))
                    .collect::<String>(),
            ),
            _ => None,
        })
        .filter(|text| {
            text.trim_start()
                .to_ascii_lowercase()
                .starts_with("v=bimi1")
        })
        .collect();
    match records.as_slice() {
        [record] => Some(record.clone()),
        _ => None,
    }
}

/// The `a=` certificate location; a record without one is self-asserted and shows no logo.
fn parse_record(record: &str) -> Option<String> {
    record.split(';').find_map(|tag| {
        let (name, value) = tag.split_once('=')?;
        let value = value.trim();
        (name.trim().eq_ignore_ascii_case("a") && value.starts_with("https://"))
            .then(|| value.to_owned())
    })
}

async fn fetch_certificate(fetch: &SafeFetch, url: &str) -> Option<Vec<u8>> {
    let request = SafeRequest {
        method: Method::GET,
        headers: HeaderMap::new(),
        timeout: Duration::from_secs(5),
        max_bytes: MAX_CERT_BYTES,
        max_redirects: 2,
        body: None,
    };
    let response = fetch.fetch(url, &request).await.ok()?;
    response.status.is_success().then_some(response.body)
}

fn pem_certificates(pem: &[u8]) -> Vec<CertificateDer<'static>> {
    Pem::iter_from_buffer(pem)
        .filter_map(Result::ok)
        .filter(|block| block.label == "CERTIFICATE")
        .map(|block| CertificateDer::from(block.contents))
        .collect()
}

/// The SVG inside a mark certificate for `domain` that chains to a pinned root at `now`.
fn verified_logo(pem: &[u8], domain: &str, now: UnixTime) -> Option<Vec<u8>> {
    let certificates = pem_certificates(pem);
    let (leaf, intermediates) = certificates.split_first()?;
    let anchors: Vec<TrustAnchor<'_>> = ROOTS
        .iter()
        .filter_map(|root| webpki::anchor_from_trusted_cert(root).ok())
        .collect();
    let end_entity = EndEntityCert::try_from(leaf).ok()?;
    // Mark intermediates may omit the EKU, so the chain allows that and the leaf is checked below.
    end_entity
        .verify_for_usage(
            webpki::ALL_VERIFICATION_ALGS,
            &anchors,
            intermediates,
            now,
            KeyUsage::required_if_present(BIMI_EKU),
            None,
            None,
        )
        .ok()?;
    end_entity
        .verify_is_valid_for_subject_name(&ServerName::try_from(domain).ok()?)
        .ok()?;
    let (_, parsed) = x509_parser::parse_x509_certificate(leaf).ok()?;
    let eku = parsed.extended_key_usage().ok()??;
    if !eku
        .value
        .other
        .iter()
        .any(|oid| oid.to_id_string() == BIMI_EKU_OID)
    {
        return None;
    }
    let extension = parsed
        .iter_extensions()
        .find(|extension| extension.oid.to_id_string() == LOGOTYPE_OID)?;
    let encoded = find_logo(extension.value, 0)?;
    let compressed = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .ok()?;
    let mut svg = Vec::new();
    flate2::read::GzDecoder::new(compressed.as_slice())
        .take(MAX_SVG_BYTES + 1)
        .read_to_end(&mut svg)
        .ok()?;
    (svg.len() as u64 <= MAX_SVG_BYTES).then_some(svg)
}

/// The first SVG data URL anywhere in the logotype extension's DER.
fn find_logo(mut input: &[u8], depth: u8) -> Option<&[u8]> {
    while !input.is_empty() {
        let (tag, content, rest) = tlv(input)?;
        if tag & 0x20 != 0 {
            if depth < 12
                && let Some(found) = find_logo(content, depth + 1)
            {
                return Some(found);
            }
        } else if tag == 0x16
            && let Some(data) = content.strip_prefix(SVG_DATA_PREFIX)
        {
            return Some(data);
        }
        input = rest;
    }
    None
}

fn tlv(input: &[u8]) -> Option<(u8, &[u8], &[u8])> {
    let (&tag, rest) = input.split_first()?;
    let (&first, rest) = rest.split_first()?;
    let (length, rest) = if first < 0x80 {
        (usize::from(first), rest)
    } else {
        let count = usize::from(first & 0x7f);
        if count == 0 || count > 3 || rest.len() < count {
            return None;
        }
        let (bytes, rest) = rest.split_at(count);
        let length = bytes
            .iter()
            .fold(0usize, |total, &byte| (total << 8) | usize::from(byte));
        (length, rest)
    };
    (rest.len() >= length).then(|| {
        let (content, rest) = rest.split_at(length);
        (tag, content, rest)
    })
}

/// Renders the SVG square, never loading the files or images it might name.
fn rasterize(svg: &[u8]) -> Option<String> {
    use resvg::{tiny_skia, usvg};
    let resolvers = usvg::Resolvers {
        image_href: usvg::ImageHrefResolver {
            resolve_data: Box::new(|_, _, _, _| None),
            resolve_string: Box::new(|_, _, _| None),
        },
    };
    let tree = usvg::Tree::from_data(svg, &usvg::Options::default(), &resolvers).ok()?;
    let size = tree.size();
    let scale = LOGO_PIXELS as f32 / size.width().max(size.height());
    let mut pixmap = tiny_skia::Pixmap::new(LOGO_PIXELS, LOGO_PIXELS)?;
    resvg::render(
        &tree,
        tiny_skia::Transform::from_scale(scale, scale),
        &mut pixmap.as_mut(),
    );
    let pixels: Vec<u8> = pixmap
        .pixels()
        .iter()
        .flat_map(|pixel| {
            let color = pixel.demultiply();
            [color.red(), color.green(), color.blue(), color.alpha()]
        })
        .collect();
    let encoded = webp::Encoder::from_rgba(&pixels, LOGO_PIXELS, LOGO_PIXELS)
        .encode_simple(false, WEBP_QUALITY)
        .ok()?;
    Some(format!(
        "data:image/webp;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&*encoded)
    ))
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;

    const WISE: &[u8] = include_bytes!("sender_logo/test-wise.com.pem");

    /// 2027-01-01, inside the fixture's validity (2026-07-01 to 2027-07-30).
    fn valid_time() -> UnixTime {
        UnixTime::since_unix_epoch(Duration::from_secs(1_798_761_600))
    }

    #[test]
    fn a_pinned_mark_certificate_yields_its_logo() {
        let svg = verified_logo(WISE, "wise.com", valid_time()).expect("verified logo");
        assert!(String::from_utf8_lossy(&svg).contains("<svg"));
        let logo = rasterize(&svg).expect("rasterized");
        assert!(logo.starts_with("data:image/webp;base64,"));
        assert!(logo.len() < 16 * 1024);
    }

    #[test]
    fn another_domain_an_expired_chain_or_an_unpinned_root_yields_nothing() {
        assert!(verified_logo(WISE, "wise.example", valid_time()).is_none());
        let expired = UnixTime::since_unix_epoch(Duration::from_secs(1_830_297_600));
        assert!(verified_logo(WISE, "wise.com", expired).is_none());
        let leaf_only = pem_certificates(WISE);
        let pem = x509_leaf_as_pem(&leaf_only[0]);
        assert!(verified_logo(pem.as_bytes(), "wise.com", valid_time()).is_none());
        assert!(
            verified_logo(
                include_bytes!("sender_logo/mark-roots.pem"),
                "wise.com",
                valid_time()
            )
            .is_none()
        );
    }

    fn x509_leaf_as_pem(der: &CertificateDer<'_>) -> String {
        let body = base64::engine::general_purpose::STANDARD.encode(der.as_ref());
        format!("-----BEGIN CERTIFICATE-----\n{body}\n-----END CERTIFICATE-----\n")
    }

    #[test]
    fn records_need_an_https_certificate() {
        assert_eq!(
            parse_record("v=BIMI1; l=https://x.example/l.svg; a=https://x.example/c.pem"),
            Some("https://x.example/c.pem".into())
        );
        assert_eq!(
            parse_record("v=BIMI1; l=https://x.example/l.svg; a=;"),
            None
        );
        assert_eq!(parse_record("v=BIMI1; a=http://x.example/c.pem"), None);
    }

    #[test]
    fn lookups_climb_at_most_two_parents_and_never_to_a_bare_tld() {
        assert_eq!(
            candidates("em.mail.shop.example").collect::<Vec<_>>(),
            ["em.mail.shop.example", "mail.shop.example", "shop.example"]
        );
        assert_eq!(
            candidates("shop.example").collect::<Vec<_>>(),
            ["shop.example"]
        );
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
