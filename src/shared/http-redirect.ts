export function shouldRewriteRedirectToGet(status: number, method: string): boolean {
  const normalizedMethod = method.toUpperCase();
  return (status === 303 && normalizedMethod !== "HEAD") ||
    ((status === 301 || status === 302) && normalizedMethod === "POST");
}
