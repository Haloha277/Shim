const button = document.querySelector<HTMLButtonElement>("#run");
const status = document.querySelector<HTMLParagraphElement>("#status");

button?.addEventListener("click", async () => {
  if (button.disabled) return;
  button.disabled = true;
  if (status) status.textContent = "Requesting Firefox permissions…";
  try {
    const granted = await browser.permissions.request({
      permissions: ["userScripts"],
      origins: ["<all_urls>"]
    });
    if (!granted) throw new Error("Firefox did not grant userScripts and host permissions.");
    const response = await browser.runtime.sendMessage({ type: "SHIM_ANDROID_E2E_START" }) as { ok?: boolean };
    if (!response?.ok) throw new Error("The Android lifecycle harness did not start.");
    if (status) status.textContent = "Permissions granted. Waiting for real browser lifecycle events…";
  } catch (error) {
    if (status) status.textContent = "FAILED: " + String(error);
    button.disabled = false;
  }
});
