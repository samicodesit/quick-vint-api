const extensionId = "mommklhpammnlojjobejddmidmdcalcl";
export const extensionStoreUrl = `https://chromewebstore.google.com/detail/autolister-ai-vinted-desc/${extensionId}`;

export async function extensionInstalled(): Promise<boolean> {
  const runtime = (window as any).chrome?.runtime;
  if (!runtime?.sendMessage) return false;
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout>;
    const finish = (value: boolean) => {
      clearTimeout(timer);
      resolve(value);
    };
    timer = setTimeout(() => finish(false), 900);
    try {
      runtime.sendMessage(
        extensionId,
        { type: "PING" },
        (response: unknown) => {
          finish(!runtime.lastError && Boolean(response));
        },
      );
    } catch {
      finish(false);
    }
  });
}
