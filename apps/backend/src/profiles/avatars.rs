//! Avatar changes: the account and its picture's variants change in one transaction, so an account has one whole picture or none.

use base64::Engine;
use base64::alphabet;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use rand::RngExt;
use sea_orm::TransactionTrait;
use solace_api_types::profiles::AvatarResponse;

use super::queries;
use super::service::uploaded_avatar_path;
use super::variants::{self, UPLOAD_SIZE_PX, VARIANT_SIZES};
use crate::error::AppError;
use crate::state::AppState;

/// `Buffer.from(image, "base64")`: whitespace, URL-safe letters and missing padding are tolerated; garbage decodes to nothing.
const LENIENT_BASE64: GeneralPurpose = GeneralPurpose::new(
    &alphabet::STANDARD,
    GeneralPurposeConfig::new()
        .with_decode_padding_mode(DecodePaddingMode::Indifferent)
        .with_decode_allow_trailing_bits(true),
);

fn decode_upload(image: &str) -> Vec<u8> {
    let normalized: String = image
        .chars()
        .filter(|c| !c.is_ascii_whitespace())
        .map(|c| match c {
            '-' => '+',
            '_' => '/',
            other => other,
        })
        .collect();
    LENIENT_BASE64.decode(normalized).unwrap_or_default()
}

/// `solaceAvatarVariantSize`: the smallest stored variant that still looks sharp at `pixels`.
fn variant_size(pixels: u32) -> u32 {
    VARIANT_SIZES
        .into_iter()
        .find(|size| *size >= pixels)
        .unwrap_or(UPLOAD_SIZE_PX)
}

/// `streamUploadedAvatar`: the WebP bytes; `None` when no account has this picture.
pub async fn stream_uploaded(
    state: &AppState,
    avatar_id: &str,
    size: Option<u32>,
) -> Result<Option<Vec<u8>>, AppError> {
    let size = variant_size(size.unwrap_or(UPLOAD_SIZE_PX));
    Ok(queries::variant(&state.db, avatar_id, size).await?)
}

/// `uploadAvatar`: replaces the caller's picture.
pub async fn upload(
    state: &AppState,
    user_id: &str,
    image: &str,
) -> Result<AvatarResponse, AppError> {
    // Encoding comes first, so the row lock never waits on it.
    let variants = variants::encode_variants(decode_upload(image)).await?;
    let avatar_id = URL_SAFE_NO_PAD.encode(rand::rng().random::<[u8; 16]>());
    let transaction = state.db.begin().await?;
    queries::point_at(&transaction, user_id, Some(&avatar_id)).await?;
    queries::delete_variants(&transaction, user_id).await?;
    queries::insert_variants(&transaction, user_id, &avatar_id, variants).await?;
    transaction.commit().await?;
    Ok(AvatarResponse {
        image: Some(uploaded_avatar_path(&avatar_id)),
    })
}

/// `removeAvatar`.
pub async fn remove(state: &AppState, user_id: &str) -> Result<AvatarResponse, AppError> {
    let transaction = state.db.begin().await?;
    queries::point_at(&transaction, user_id, None).await?;
    queries::delete_variants(&transaction, user_id).await?;
    transaction.commit().await?;
    Ok(AvatarResponse { image: None })
}

#[cfg(test)]
mod tests {
    use image::DynamicImage;
    use sea_orm::{ConnectionTrait, Statement};

    use super::*;
    use crate::config::Config;
    use crate::db::scratch::ScratchDatabase;

    const USER: &str = "avatar-test-user";
    const PREVIOUS: &str = "previous";

    /// Raises inside the transaction that changes `avatar_id`, at the update or at commit, while the fault row exists.
    const FAULTS: &str = r#"
        CREATE TABLE avatar_fault (kind text PRIMARY KEY);
        CREATE FUNCTION avatar_fault() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF EXISTS (SELECT 1 FROM avatar_fault WHERE kind = TG_ARGV[0]) THEN
            RAISE EXCEPTION '% failed', TG_ARGV[0];
          END IF;
          RETURN NEW;
        END $$;
        CREATE TRIGGER avatar_update_fault BEFORE UPDATE ON "user" FOR EACH ROW
          WHEN (NEW.avatar_id IS DISTINCT FROM OLD.avatar_id) EXECUTE FUNCTION avatar_fault('update');
        CREATE CONSTRAINT TRIGGER avatar_commit_fault AFTER UPDATE ON "user"
          DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
          WHEN (NEW.avatar_id IS DISTINCT FROM OLD.avatar_id) EXECUTE FUNCTION avatar_fault('commit');
    "#;

    struct Fixture {
        state: AppState,
        _database: ScratchDatabase,
    }

    /// A user whose current picture is `previous`, on a fresh database.
    async fn fixture() -> Fixture {
        let database = ScratchDatabase::create().await;
        let config = Config::for_tests(&[("DATABASE_URL", &database.url)]);
        let state = AppState::new(config, database.db.clone()).unwrap();
        state
            .db
            .execute_unprepared(&format!(
                "INSERT INTO \"user\" (id, name, email, email_verified, avatar_id, image, created_at, updated_at) \
                 VALUES ('{USER}', 'Avatar Test', 'avatar-test@example.com', true, '{PREVIOUS}', '/api/profiles/avatars/{PREVIOUS}', now(), now()); \
                 INSERT INTO profile_picture (avatar_id, size, user_id, webp) \
                 SELECT '{PREVIOUS}', size, '{USER}', 'webp' FROM unnest(ARRAY[32, 64, 128, 256, 512]) AS size"
            ))
            .await
            .unwrap();
        state.db.execute_unprepared(FAULTS).await.unwrap();
        Fixture {
            state,
            _database: database,
        }
    }

    impl Fixture {
        async fn fault(&self, kind: &str) {
            self.state
                .db
                .execute_unprepared(&format!("INSERT INTO avatar_fault VALUES ('{kind}')"))
                .await
                .unwrap();
        }

        /// The account's `avatar_id` and `image`, then every stored `avatar_id/size`.
        async fn stored(&self) -> Vec<String> {
            self.state
                .db
                .query_all_raw(Statement::from_string(
                    self.state.db.get_database_backend(),
                    "SELECT line FROM (\
                       SELECT 0 AS part, 0 AS size, coalesce(avatar_id, '-') || ' ' || coalesce(image, '-') AS line FROM \"user\" \
                       UNION ALL SELECT 1, size, avatar_id || '/' || size FROM profile_picture\
                     ) lines ORDER BY part, size",
                ))
                .await
                .unwrap()
                .iter()
                .map(|row| row.try_get("", "line").unwrap())
                .collect()
        }

        async fn upload(&self) -> Result<AvatarResponse, AppError> {
            upload(&self.state, USER, &picture()).await
        }
    }

    fn whole(avatar_id: &str) -> Vec<String> {
        std::iter::once(format!("{avatar_id} /api/profiles/avatars/{avatar_id}"))
            .chain(VARIANT_SIZES.map(|size| format!("{avatar_id}/{size}")))
            .collect()
    }

    fn picture() -> String {
        let mut png = Vec::new();
        DynamicImage::new_rgb8(8, 8)
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();
        base64::engine::general_purpose::STANDARD.encode(png)
    }

    fn failed_with(result: Result<AvatarResponse, AppError>, needle: &str) {
        match result {
            Err(AppError::Internal(message)) => assert!(message.contains(needle), "{message}"),
            other => panic!("expected an internal error mentioning {needle}, got {other:?}"),
        }
    }

    #[test]
    fn uploads_decode_like_node_buffers() {
        assert_eq!(decode_upload("aGVs\nbG8"), b"hello");
        assert_eq!(decode_upload("-_8="), [0xfb, 0xff]);
        assert!(decode_upload("!!!!").is_empty());
    }

    #[tokio::test]
    async fn an_upload_replaces_every_variant_and_a_removal_leaves_none() {
        let fixture = fixture().await;
        let image = fixture.upload().await.unwrap().image.unwrap();
        let avatar_id = image.trim_start_matches("/api/profiles/avatars/");
        assert_eq!(fixture.stored().await, whole(avatar_id));
        remove(&fixture.state, USER).await.unwrap();
        assert_eq!(fixture.stored().await, ["- -"]);
    }

    #[tokio::test]
    async fn a_failed_change_keeps_the_whole_current_picture() {
        for kind in ["update", "commit"] {
            let fixture = fixture().await;
            fixture.fault(kind).await;
            let needle = format!("{kind} failed");
            failed_with(fixture.upload().await, &needle);
            failed_with(remove(&fixture.state, USER).await, &needle);
            assert_eq!(fixture.stored().await, whole(PREVIOUS));
        }
    }
}
