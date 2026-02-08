#!/usr/bin/env node

/**
 * linkChecker.js — Public APIs Link Checker
 *
 * Reads the README.md from the public-apis repository, extracts every API URL
 * from the markdown table entries, checks each one with an HTTP HEAD request
 * (falling back to GET if HEAD fails), and reports broken links.
 *
 * How to run:
 *   1. Make sure you have Node.js (>=14) installed.
 *   2. Install dependencies:
 *        cd scripts && npm install
 *   3. Run the script:
 *        node scripts/linkChecker.js
 *
 * Output:
 *   - Console summary with counts of working vs broken URLs.
 *   - A file called "broken-links.json" saved in the scripts/ directory
 *     containing details of every broken link.
 */

const fs = require("fs");
const path = require("path");
const axios = require("axios");

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/** Path to the README.md relative to this script's parent directory. */
const README_PATH = path.resolve(__dirname, "..", "README.md");

/** Where to write the broken-links report. */
const OUTPUT_PATH = path.resolve(__dirname, "..", "broken-links.json");

/** Maximum number of concurrent requests to avoid overwhelming servers. */
const CONCURRENCY = 10;

/** Per-request timeout in milliseconds. */
const TIMEOUT_MS = 10000;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Parse the README.md content and return an array of { name, url } objects
 * extracted from the markdown table rows.
 *
 * The actual API tables have 5 pipe-delimited columns:
 *   | [API Name](https://example.com) | Description | Auth | HTTPS | CORS |
 *
 * We match only those rows (not the 3-column promotional table at the top)
 * and extract the first markdown link from each row.
 */
function extractUrls(markdown) {
  const lines = markdown.split("\n");

  // Match a table row that has at least 5 pipe-separated columns and starts
  // with a markdown link in the first cell.
  const rowRegex =
    /^\|\s*\[([^\]]+)\]\((https?:\/\/[^)]+)\)\s*\|.*\|.*\|.*\|.*\|/;

  const entries = [];
  const seen = new Set();

  for (const line of lines) {
    const match = line.match(rowRegex);
    if (match) {
      const name = match[1].trim();
      const url = match[2].trim();

      // Deduplicate by URL so we don't check the same link twice.
      if (!seen.has(url)) {
        seen.add(url);
        entries.push({ name, url });
      }
    }
  }

  return entries;
}

/**
 * Check a single URL. Tries HEAD first; if that fails (some servers reject
 * HEAD), falls back to GET. Returns an object describing the result.
 */
async function checkUrl({ name, url }) {
  const config = {
    timeout: TIMEOUT_MS,
    maxRedirects: 5,
    validateStatus: () => true, // don't throw on non-2xx
    headers: {
      "User-Agent":
        "Mozilla/5.0 (compatible; PublicAPIsLinkChecker/1.0; +https://github.com/public-apis/public-apis)",
    },
  };

  try {
    // Attempt HEAD first — it's lighter.
    let response = await axios.head(url, config);

    // If HEAD returns a server error or method-not-allowed, retry with GET.
    if (response.status >= 400) {
      response = await axios.get(url, { ...config, maxContentLength: 50000 });
    }

    return {
      name,
      url,
      status: response.status,
      ok: response.status >= 200 && response.status < 400,
    };
  } catch (error) {
    // Network errors, timeouts, DNS failures, etc.
    return {
      name,
      url,
      status: null,
      ok: false,
      error: error.code || error.message,
    };
  }
}

/**
 * Process an array of items with a limited concurrency.
 * Returns an array of results in the same order as the input.
 */
async function processInBatches(items, batchSize, handler) {
  const results = [];

  for (let i = 0; i < items.length; i += batchSize) {
    const batch = items.slice(i, i + batchSize);
    const batchResults = await Promise.all(batch.map(handler));
    results.push(...batchResults);

    // Progress indicator
    const checked = Math.min(i + batchSize, items.length);
    process.stdout.write(`\r  Checked ${checked} / ${items.length} URLs...`);
  }

  // Clear the progress line.
  process.stdout.write("\n");
  return results;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  // 1. Read the README.
  console.log(`Reading ${README_PATH} ...`);
  if (!fs.existsSync(README_PATH)) {
    console.error(`ERROR: README.md not found at ${README_PATH}`);
    process.exit(1);
  }
  const markdown = fs.readFileSync(README_PATH, "utf-8");

  // 2. Extract URLs from the markdown tables.
  const entries = extractUrls(markdown);
  console.log(`Found ${entries.length} unique API URLs.\n`);

  if (entries.length === 0) {
    console.log("No URLs found — nothing to check.");
    process.exit(0);
  }

  // 3. Check every URL.
  console.log(
    `Checking URLs (concurrency: ${CONCURRENCY}, timeout: ${TIMEOUT_MS}ms)...`
  );
  const results = await processInBatches(entries, CONCURRENCY, checkUrl);

  // 4. Separate working from broken.
  const working = results.filter((r) => r.ok);
  const broken = results.filter((r) => !r.ok);

  // 5. Log broken URLs.
  if (broken.length > 0) {
    console.log(`\n❌  Broken URLs (${broken.length}):\n`);
    for (const entry of broken) {
      const status = entry.status !== null ? `HTTP ${entry.status}` : "N/A";
      const errorMsg = entry.error ? ` (${entry.error})` : "";
      console.log(`  [${status}${errorMsg}] ${entry.name}`);
      console.log(`    ${entry.url}`);
    }
  }

  // 6. Print summary.
  console.log("\n========================================");
  console.log("           LINK CHECK SUMMARY           ");
  console.log("========================================");
  console.log(`  Total URLs checked : ${results.length}`);
  console.log(`  ✅  Working        : ${working.length}`);
  console.log(`  ❌  Broken         : ${broken.length}`);
  console.log("========================================\n");

  // 7. Save broken links to JSON.
  const brokenReport = broken.map((entry) => ({
    name: entry.name,
    url: entry.url,
    status: entry.status,
    error: entry.error || null,
  }));

  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(brokenReport, null, 2), "utf-8");
  console.log(`Broken links saved to ${OUTPUT_PATH}`);
}

main().catch((err) => {
  console.error("Unexpected error:", err);
  process.exit(1);
});
