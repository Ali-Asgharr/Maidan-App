require('dotenv').config();

const requiredEnvVars = ['JWT_SECRET', 'DATABASE_URL'];
for (const key of requiredEnvVars) {
  if (!process.env[key]) {
    throw new Error(`Missing required environment variable: ${key}. Refusing to start with an insecure default.`);
  }
}

// 32 bytes is the minimum recommended entropy for an HS256 signing key —
// short enough to be typo'd during setup, so this catches something like
// JWT_SECRET=changeme before it ever signs a real token.
if (process.env.JWT_SECRET.length < 32) {
  throw new Error('JWT_SECRET is too short (must be at least 32 characters). Generate a long random secret.');
}

module.exports = {
  port: process.env.PORT || 5000,
  jwtSecret: process.env.JWT_SECRET,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '6h',
  corsOrigin: process.env.CORS_ORIGIN || '*',
  bcryptSaltRounds: parseInt(process.env.BCRYPT_SALT_ROUNDS, 10) || 12,
  // Optional — the AI chatbot endpoint (/api/ai/ask) is disabled with a 503
  // rather than crashing server startup when this is unset, since it's an
  // add-on feature, not core to the app.
  geminiApiKey: process.env.GEMINI_API_KEY || null,
  // "-latest" alias lets Google roll the underlying model forward without
  // this needing an update every time a specific version is retired (which
  // is what happened testing this: gemini-2.5-flash and gemini-3.5-flash both
  // 404'd/rate-limited for a brand-new API key within the same session).
  geminiModel: process.env.GEMINI_MODEL || 'gemini-flash-lite-latest',
  // Optional — forgot-password is disabled with a 503 (not a crash) when
  // unset. Whoever owns the Brevo account (client, in production) supplies
  // their own key; nothing here depends on a specific account.
  brevoApiKey: process.env.BREVO_API_KEY || null,
  brevoSenderEmail: process.env.BREVO_SENDER_EMAIL || null,
  brevoSenderName: process.env.BREVO_SENDER_NAME || 'Maidan Sports Complex',
  // Registration is restricted to @maidan.pk addresses by default (see
  // middleware/validators/auth.validators.js) — set to 'false' only for
  // pre-launch testing before real company mailboxes exist. Flip it back
  // (or just unset it) once @maidan.pk email is actually available.
  requireCompanyEmail: process.env.REQUIRE_COMPANY_EMAIL !== 'false',
};
