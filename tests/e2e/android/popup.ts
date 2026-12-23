export {};
const button = document.querySelector<HTMLButtonElement>("#run");
const clipboardButton = document.querySelector<HTMLButtonElement>("#grant-clipboard");
const statusElement = document.querySelector<HTMLParagraphElement>("#status");
const permissionsApi = browser.permissions as unknown as {
  request(details: { permissions: string[]; origins: string[] }): Promise<boolean>;
};

button?.addEventListener("click", async () => {
  if (button.disabled) return;
  button.disabled = true;
  if (statusElement) statusElement.textContent = "Requesting Firefox userScripts permission…";
  try {
    const granted = await permissionsApi.request({ permissions: ["userScripts"], origins: [] });
    const hostGranted = await permissionsApi.request({ permissions: [], origins: ["http://10.0.2.2/*"] });
    if (!hostGranted) throw new Error("Firefox did not grant the Android XHR fixture host permission.");
    if (!granted) throw new Error("Firefox did not grant userScripts and host permissions.");
    if (clipboardButton) clipboardButton.disabled = false;
    if (statusElement) statusElement.textContent = "Script execution permission granted. Grant clipboard access in the next step.";
  } catch (error) {
    if (statusElement) statusElement.textContent = "FAILED: " + String(error);
    button.disabled = false;
  }
});

clipboardButton?.addEventListener("click", async () => {
  if (clipboardButton.disabled) return;
  clipboardButton.disabled = true;
  if (statusElement) statusElement.textContent = "Requesting Firefox clipboardWrite permission…";
  try {
    const granted = await permissionsApi.request({ permissions: ["clipboardWrite"], origins: [] });
    if (!granted) throw new Error("Firefox did not grant clipboardWrite permission.");
    const response = await browser.runtime.sendMessage({ type: "SHIM_ANDROID_E2E_START" }) as { ok?: boolean };
    if (!response?.ok) throw new Error("The Android lifecycle harness did not start.");
    if (statusElement) statusElement.textContent = "Permissions granted. Waiting for real browser lifecycle and GM API checks…";
  } catch (error) {
    if (statusElement) statusElement.textContent = "FAILED: " + String(error);
    clipboardButton.disabled = false;
  }
});
