import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

function pwaBootstrap() {
  const source = readFileSync(new URL("./src/pwa/bootstrap.js", import.meta.url), "utf8");
  const fileName = `assets/pwa-bootstrap-${createHash("sha256").update(source).digest("hex").slice(0, 12)}.js`;
  let building = false;
  return {
    name: "pwa-bootstrap",
    configResolved(config) { building = config.command === "build"; },
    transformIndexHtml(html) {
      return html.replace("/__PWA_BOOTSTRAP__", building ? `/${fileName}` : "/src/pwa/bootstrap.js");
    },
    generateBundle() { this.emitFile({ type: "asset", fileName, source }); },
  };
}

function homepageBannerPreload() {
  let wordpressHost = "";
  return {
    name: "homepage-banner-preload",
    configResolved(config) {
      const url = config.env.VITE_WORDPRESS_URL;
      if (!url) return;
      try {
        wordpressHost = new URL(url).hostname.toLowerCase();
      } catch {
        // The storefront resolver ignores an invalid optional WordPress URL too.
      }
    },
    transformIndexHtml(html) {
      return html.replace('"__MUMBAI_WP_HOST__"', JSON.stringify(wordpressHost));
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), homepageBannerPreload(), pwaBootstrap()],

  optimizeDeps: {
    include: [
      "react",
      "react-dom",
      "react-dom/client",
      "react-router-dom",
      "axios",
      "swiper/react",
      "swiper/modules",
      "dompurify",
      "lucide-react",
    ],
  },

  server: {
    proxy: {
      "/api/store": {
        target: process.env.VITE_WORDPRESS_PROXY_TARGET || "https://mumbai-collection.local",
        changeOrigin: true,
        secure: false,

        rewrite: (path) =>
          path.replace("/api/store", "/wp-json/wc/store/v1"),

        /*
         * Fix: WordPress's access-control-expose-headers does not include
         * 'Nonce', so the browser's CORS policy silently drops it before
         * Axios can read it in storeApi.js. The nonce variable stays "",
         * every POST to add-item sends Nonce: "" and WooCommerce returns
         * 401 woocommerce_rest_missing_nonce.
         *
         * The Vite proxy intercepts the response server-side (no CORS
         * restrictions here) and patches the expose header list to also
         * include Nonce, so the browser can read it correctly.
         */
        configure: (proxy) => {
          proxy.on("proxyRes", (proxyRes) => {
            const expose =
              proxyRes.headers["access-control-expose-headers"] || "";

            const parts = expose
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);

            if (!parts.map((p) => p.toLowerCase()).includes("nonce")) {
              parts.push("Nonce");
            }
            if (!parts.map((p) => p.toLowerCase()).includes("nonce-timestamp")) {
              parts.push("Nonce-Timestamp");
            }

            proxyRes.headers["access-control-expose-headers"] =
              parts.join(", ");
          });
        },
      },
      "/api": {
        target: process.env.VITE_API_PROXY_TARGET || "http://localhost:5000",
        changeOrigin: true,
        secure: false,
      },
    },
  },
});
