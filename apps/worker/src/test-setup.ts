// Loaded before every test file (see the "test" script). The unit tests mock
// all network access, but importing worker modules validates env at import
// time, so provide harmless placeholders when nothing real is configured.
process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
