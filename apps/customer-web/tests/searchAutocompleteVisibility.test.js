import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeSearchQuery, SEARCH_MAX_PAGE } from "../src/utils/searchQuery.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const headerPath = path.resolve(__dirname, "../src/components/layout/Header.jsx");
const searchBarPath = path.resolve(__dirname, "../src/components/layout/SearchBar.jsx");

test("Search Autocomplete Visibility & Header Overflow Protection Suite", async (t) => {
  const headerSource = fs.readFileSync(headerPath, "utf8");
  const searchBarSource = fs.readFileSync(searchBarPath, "utf8");

  await t.test("1. Header does not hard-clip autocomplete dropdown when search row is visible", () => {
    assert.ok(
      headerSource.includes('className="min-h-0 overflow-visible"'),
      "Search container must keep overflow visible"
    );
    assert.ok(
      !headerSource.includes('<div className="overflow-hidden min-h-0">'),
      "Header must not have unconditional overflow-hidden wrapping the search row"
    );
  });

  await t.test("2. Header keeps search row elevated and omits the removed category icon bar", () => {
    assert.ok(
      headerSource.includes("z-20") && !headerSource.includes("CategoryIconBar"),
      "Search grid row must keep z-20 and Header must not render CategoryIconBar"
    );
  });

  await t.test("3. SearchBar listbox has proper accessibility attributes and positioning", () => {
    assert.ok(
      searchBarSource.includes('id="search-autocomplete-listbox"'),
      "SearchBar must declare #search-autocomplete-listbox"
    );
    assert.ok(
      searchBarSource.includes('role="listbox"'),
      "SearchBar dropdown must have role='listbox'"
    );
    assert.ok(
      searchBarSource.includes("absolute") &&
      searchBarSource.includes("top-full") &&
      searchBarSource.includes("z-50"),
      "SearchBar dropdown must be absolutely positioned below search bar with z-50"
    );
  });

  await t.test("4. SearchBar suggestions render readable results with hover and highlight states", () => {
    assert.ok(
      searchBarSource.includes("HighlightMatch"),
      "SearchBar suggestions must highlight query match in product title"
    );
    assert.match(searchBarSource, /aria-selected=\{isSelected\}/);
  });

  await t.test("Search input and direct result URLs use bounded, normalized queries", () => {
    assert.equal(normalizeSearchQuery("  blue   pen  "), "blue pen");
    assert.equal(normalizeSearchQuery("x".repeat(101)).length, 100);
    assert.equal(SEARCH_MAX_PAGE, 500);
  });
});
