export {};
const button = document.querySelector<HTMLButtonElement>("#run");
const statusElement = document.querySelector<HTMLParagraphElement>("#status");

button?.addEventListener("click", async () => {
  if (button.disabled) return;
  button.disabled = true;
  if (statusElement) statusElement.textContent = "Requesting Firefox permissions…";
  try {
    const permissionsApi = browser.permissions as unknown as { request(details: { permissions: string[]; origins: string[] }): Promise<boolean> };
    const granted = await permissionsApi.request({
      permissions: ["userScripts", "clipboardWrite"],
      origins: []
    });
    if (!granted) throw new Error("Firefox did not grant userScripts and host permissions.");
    const response = await browser.runtime.sendMessage({ type: "SHIM_ANDROID_E2E_START" }) as { ok?: boolean };
    if (!response?.ok) throw new Error("The Android lifecycle harness did not start.");
    if (statusElement) statusElement.textContent = "Permissions granted. Waiting for real browser lifecycle events…";
  } catch (error) {
    if (statusElement) statusElement.textContent = "FAILED: " + String(error);
    button.disabled = false;
  }
});
