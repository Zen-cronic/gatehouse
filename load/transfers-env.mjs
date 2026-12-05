// Pins the transfer load scripts to a disposable stack: the b-transfers stack
// on port 8190 (the default), or the probe stack on 8186 for the integrated
// runs. Import this before ./lib.mjs, which reads BASE_URL when it loads.
process.env.BASE_URL = process.env.BASE_URL || 'http://localhost:8190';
if (!/^http:\/\/(localhost|127\.0\.0\.1):(8190|8186)\/?$/.test(process.env.BASE_URL)) {
  console.error(`refusing to run: BASE_URL is ${process.env.BASE_URL}, the transfer scripts only target http://localhost:8190 or the probe on 8186`);
  process.exit(2);
}
