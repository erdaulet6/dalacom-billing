/** First run: migrations + demo data. */
import "./migrate.ts";
await import("./seed.ts");
