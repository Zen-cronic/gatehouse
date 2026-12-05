// Pins the transfer load scripts to the disposable b-transfers stack on port
// 8190. Import this before ./lib.mjs, which reads BASE_URL when it loads.
process.env.BASE_URL = process.env.BASE_URL || 'http://localhost:8190';
if (!/^http:\/\/(localhost|127\.0\.0\.1):8190\/?$/.test(process.env.BASE_URL)) {
  console.error(`refusing to run: BASE_URL is ${process.env.BASE_URL}, the transfer scripts only target http://localhost:8190`);
  process.exit(2);
}
