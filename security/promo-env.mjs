// Sets the default BASE_URL for the promo security scripts before the shared
// helpers read it. Imported first by promo-lib.mjs.
if (!process.env.BASE_URL) process.env.BASE_URL = 'http://localhost:8192';
