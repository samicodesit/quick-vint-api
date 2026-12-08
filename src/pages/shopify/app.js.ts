import { build } from "esbuild";

export const GET = async () => {
  const output = await build({
    entryPoints: ["src/app/shopify/main.ts"],
    bundle: true,
    format: "esm",
    platform: "browser",
    minify: true,
    write: false,
  });
  return new Response(output.outputFiles[0].text, {
    headers: { "Content-Type": "text/javascript; charset=utf-8" },
  });
};
