use sea_orm::ConnectionTrait;
use sea_orm_migration::prelude::*;

// Refuse bounded JSON input errors while cancellation and operational/resource failures propagate.
const METADATA: &str = r#"
CREATE FUNCTION public.solace_retained_content_generation(raw text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE STRICT SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE payload jsonb;
BEGIN
    IF octet_length(raw) > 65536 THEN RETURN NULL; END IF;
    BEGIN
        IF NOT (raw IS JSON OBJECT WITH UNIQUE KEYS) THEN RETURN NULL; END IF;
        payload := raw::jsonb;
    EXCEPTION WHEN SQLSTATE '22P02' OR SQLSTATE '22P05' OR SQLSTATE '22003' OR SQLSTATE '54001' THEN
        RETURN NULL;
    END;
    IF payload - ARRAY['version', 'algorithm', 'iv', 'ciphertext'] <> '{}'::jsonb
       OR jsonb_typeof(payload -> 'version') IS DISTINCT FROM 'number'
       OR payload -> 'version' NOT IN ('1'::jsonb, '2'::jsonb)
       OR payload ->> 'algorithm' IS DISTINCT FROM 'AES-GCM'
       OR jsonb_typeof(payload -> 'iv') IS DISTINCT FROM 'string'
       OR coalesce(payload ->> 'iv', '') = ''
       OR jsonb_typeof(payload -> 'ciphertext') IS DISTINCT FROM 'string'
       OR coalesce(payload ->> 'ciphertext', '') = '' THEN
        RETURN NULL;
    END IF;
    RETURN payload -> 'version';
END;
$$;
"#;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .get_connection()
            .execute_unprepared(METADATA)
            .await?;
        Ok(())
    }
}
