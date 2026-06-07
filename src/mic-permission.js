const btn = document.getElementById("grant-btn");
const status = document.getElementById("status");

btn.addEventListener("click", async () => {
  btn.disabled = true;
  btn.textContent = "Requesting…";
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach(t => t.stop());
    status.textContent = "Microphone access granted. This window will close.";
    status.className = "status ok";
    chrome.runtime.sendMessage({ kind: "mic_permission", granted: true });
    setTimeout(() => window.close(), 800);
  } catch (err) {
    status.textContent = "Permission denied. Please try again or check your browser settings.";
    status.className = "status err";
    btn.disabled = false;
    btn.textContent = "Try again";
    chrome.runtime.sendMessage({ kind: "mic_permission", granted: false });
  }
});
