#!/usr/bin/env node

/**
 * Link Checker for Public APIs Repository
 *
 * This script fetches the README.md from the public-apis GitHub repository,
 * extracts all API URLs from the markdown table, and checks each URL to verify
 * if it returns a successful HTTP status.
 *
 * HOW TO RUN:
 * 1. Install dependencies: npm install axios
 * 2. Run the script: node linkChecker.js
 *
 * OUTPUT:
 * - Console logs showing progress and errors
 * - Summary of working vs broken URLs
 * - broken-links.json file containing all broken URLs with error details
 */

const axios = require('axios');
const fs = require('fs');

// Configuration
const README_URL = 'https://raw.githubusercontent.com/public-apis/public-apis/master/README.md';
const TIMEOUT = 5000; // 5 seconds
const MAX_CONCURRENT_REQUESTS = 5; // Limit concurrent requests to avoid overwhelming servers
const MAX_URLS_TO_CHECK = process.env.MAX_URLS ? parseInt(process.env.MAX_URLS) : undefined; // Optional limit for testing

/**
 * Fetch the README.md content from the public-apis repository
 */
async function fetchReadme() {
  console.log('Fetching README.md from public-apis repository...');
  try {
    const response = await axios.get(README_URL, { timeout: TIMEOUT });
    console.log('README.md fetched successfully.\n');
    return response.data;
  } catch (error) {
    console.error('Failed to fetch README.md:', error.message);
    process.exit(1);
  }
}

/**
 * Parse the README markdown and extract all API URLs from the table
 * The table format is: | [API Name](URL) | Description | Auth | HTTPS | CORS |
 */
function extractUrls(readmeContent) {
  console.log('Extracting URLs from README...');
  const urls = [];
  const lines = readmeContent.split('\n');

  // Regex to match markdown links in the first column of the table
  // Format: | [API Name](URL) | ...
  const urlRegex = /^\|\s*\[([^\]]+)\]\(([^)]+)\)/;

  for (const line of lines) {
    const match = line.match(urlRegex);
    if (match) {
      const apiName = match[1].trim();
      const url = match[2].trim();

      // Skip URLs that are not HTTP/HTTPS (e.g., mailto:, relative paths)
      if (url.startsWith('http://') || url.startsWith('https://')) {
        urls.push({ name: apiName, url });
      }
    }
  }

  console.log(`Extracted ${urls.length} URLs.\n`);
  return urls;
}

/**
 * Check a single URL using HEAD request first, fallback to GET if HEAD fails
 */
async function checkUrl(apiEntry) {
  const { name, url } = apiEntry;

  try {
    // Try HEAD request first (faster, doesn't download the body)
    try {
      const response = await axios.head(url, {
        timeout: TIMEOUT,
        validateStatus: (status) => status < 500, // Accept redirects and client errors
        maxRedirects: 5
      });

      if (response.status >= 200 && response.status < 400) {
        return { ...apiEntry, status: response.status, success: true };
      } else {
        return {
          ...apiEntry,
          status: response.status,
          success: false,
          error: `HTTP ${response.status}`
        };
      }
    } catch (headError) {
      // If HEAD fails, try GET request
      const response = await axios.get(url, {
        timeout: TIMEOUT,
        validateStatus: (status) => status < 500,
        maxRedirects: 5,
        maxContentLength: 1024 * 1024 // Limit to 1MB to avoid large downloads
      });

      if (response.status >= 200 && response.status < 400) {
        return { ...apiEntry, status: response.status, success: true, method: 'GET (HEAD failed)' };
      } else {
        return {
          ...apiEntry,
          status: response.status,
          success: false,
          error: `HTTP ${response.status}`
        };
      }
    }
  } catch (error) {
    // Network error, timeout, or other issues
    let errorMessage = error.message;

    if (error.code === 'ECONNABORTED') {
      errorMessage = 'Timeout';
    } else if (error.code === 'ENOTFOUND') {
      errorMessage = 'DNS resolution failed';
    } else if (error.code === 'ECONNREFUSED') {
      errorMessage = 'Connection refused';
    } else if (error.response) {
      errorMessage = `HTTP ${error.response.status}`;
    }

    return {
      ...apiEntry,
      status: error.response?.status || 'N/A',
      success: false,
      error: errorMessage
    };
  }
}

/**
 * Check URLs in batches to avoid overwhelming the system
 */
async function checkUrlsInBatches(urls, batchSize) {
  const results = [];

  for (let i = 0; i < urls.length; i += batchSize) {
    const batch = urls.slice(i, i + batchSize);
    console.log(`Checking URLs ${i + 1} to ${Math.min(i + batchSize, urls.length)} of ${urls.length}...`);

    const batchResults = await Promise.all(batch.map(checkUrl));
    results.push(...batchResults);

    // Small delay between batches to be respectful to servers
    if (i + batchSize < urls.length) {
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }

  return results;
}

/**
 * Save broken links to a JSON file
 */
function saveBrokenLinks(brokenLinks) {
  const outputData = {
    timestamp: new Date().toISOString(),
    totalBroken: brokenLinks.length,
    links: brokenLinks.map(link => ({
      name: link.name,
      url: link.url,
      status: link.status,
      error: link.error
    }))
  };

  fs.writeFileSync('broken-links.json', JSON.stringify(outputData, null, 2));
  console.log('\nBroken links saved to broken-links.json');
}

/**
 * Print summary of the check results
 */
function printSummary(results) {
  const workingUrls = results.filter(r => r.success);
  const brokenUrls = results.filter(r => !r.success);

  console.log('\n' + '='.repeat(60));
  console.log('SUMMARY');
  console.log('='.repeat(60));
  console.log(`Total URLs checked: ${results.length}`);
  console.log(`Working URLs: ${workingUrls.length} (${((workingUrls.length / results.length) * 100).toFixed(1)}%)`);
  console.log(`Broken URLs: ${brokenUrls.length} (${((brokenUrls.length / results.length) * 100).toFixed(1)}%)`);
  console.log('='.repeat(60));

  if (brokenUrls.length > 0) {
    console.log('\nBROKEN URLS:');
    console.log('-'.repeat(60));
    brokenUrls.forEach((link, index) => {
      console.log(`${index + 1}. ${link.name}`);
      console.log(`   URL: ${link.url}`);
      console.log(`   Error: ${link.error}`);
      console.log('');
    });
  }
}

/**
 * Main execution function
 */
async function main() {
  console.log('Starting Link Checker for Public APIs...\n');

  try {
    // Step 1: Fetch README
    const readmeContent = await fetchReadme();

    // Step 2: Extract URLs
    let urls = extractUrls(readmeContent);

    if (urls.length === 0) {
      console.log('No URLs found in README.md');
      process.exit(0);
    }

    // Apply optional limit for testing
    if (MAX_URLS_TO_CHECK && MAX_URLS_TO_CHECK > 0) {
      console.log(`Limiting check to first ${MAX_URLS_TO_CHECK} URLs for testing.\n`);
      urls = urls.slice(0, MAX_URLS_TO_CHECK);
    }

    // Step 3: Check all URLs
    console.log('Starting URL checks...\n');
    const results = await checkUrlsInBatches(urls, MAX_CONCURRENT_REQUESTS);

    // Step 4: Filter broken links
    const brokenLinks = results.filter(r => !r.success);

    // Step 5: Save broken links to file
    if (brokenLinks.length > 0) {
      saveBrokenLinks(brokenLinks);
    } else {
      console.log('\nNo broken links found!');
    }

    // Step 6: Print summary
    printSummary(results);

    console.log('\nLink check completed!');

  } catch (error) {
    console.error('Fatal error:', error.message);
    process.exit(1);
  }
}

// Run the script
main();
