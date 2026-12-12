import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  // relative asset paths so the demo build works from any folder or host
  base: process.env.VITE_DEMO === "1" ? "./" : "/",
  plugins: [react(), tailwindcss()],
  server: { allowedHosts: true, proxy: { "/api": "http://localhost:8000" } },
});
