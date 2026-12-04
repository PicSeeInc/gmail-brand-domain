declare module "*?raw" {
  const content: string;
  export default content;
}
declare namespace Cloudflare {
  interface Env {
    SENDGRID_API_KEY: string;
  }
}
