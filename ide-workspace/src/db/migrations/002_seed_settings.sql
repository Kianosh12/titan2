-- 002_seed_settings.sql — default currency setting (D2).
-- Default per mission brief: Iranian Toman/rial family with zero minor digits; configurable at runtime.
-- Values are JSON so further settings (locale, digit policy) need no migration.

INSERT INTO settings (key, value, updated_at)
VALUES ('currency', '{"code":"IRT","scale":0}', strftime('%Y-%m-%dT%H:%M:%fZ','now'));

INSERT INTO settings (key, value, updated_at)
VALUES ('locale', '{"numberLocale":"fa-IR","dateLocale":"fa-IR"}', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
