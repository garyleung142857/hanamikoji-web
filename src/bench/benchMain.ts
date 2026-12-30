const runBtn = document.getElementById("run-btn") as HTMLButtonElement;
const statusEl = document.getElementById("status") as HTMLSpanElement;
const outputEl = document.getElementById("output") as HTMLPreElement;

function append(line: string) {
  outputEl.textContent += `${line}\n`;
}

runBtn.addEventListener("click", () => {
  runBtn.disabled = true;
  statusEl.textContent = "Running…";
  outputEl.textContent = "";

  const worker = new Worker(new URL("./benchWorker.ts", import.meta.url), {
    type: "module",
  });

  const baseUrl = new URL("./", window.location.href).href;

  worker.onmessage = (event: MessageEvent<{ type: string; text?: string }>) => {
    const msg = event.data;
    if (msg.type === "log") {
      append(msg.text ?? "");
    } else if (msg.type === "done") {
      statusEl.textContent = "Done";
      runBtn.disabled = false;
      worker.terminate();
    } else if (msg.type === "error") {
      append(`ERROR: ${msg.text ?? "Unknown error"}`);
      statusEl.textContent = "Failed";
      runBtn.disabled = false;
      worker.terminate();
    }
  };

  worker.onerror = (err) => {
    append(`WORKER ERROR: ${err.message}`);
    statusEl.textContent = "Failed";
    runBtn.disabled = false;
    worker.terminate();
  };

  worker.postMessage({ baseUrl });
});
