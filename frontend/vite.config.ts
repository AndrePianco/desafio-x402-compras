import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  // O app e servido em /prod/app/ pelo API Gateway (stage "prod").
  base: "/prod/app/",
  plugins: [react()],
  server: { port: 5173, strictPort: true },
});
