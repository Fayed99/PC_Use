# Search a shared folder

Try asking your assistant to “Find notes related to train tickets under travel, then show me the three best filenames.” A note that mentions railway stations can appear even if it never uses the word *train*, provided other files in the same search connect those terms.

## Pick a search tool

| Tool | Best use | Permissions |
| --- | --- | --- |
| `find_files` | Filter file paths by substring, extension, size and date | Filter files |
| `search` | Find a literal name or text match | Search and, for contents, Read text |
| `semantic_search` | Rank related UTF-8 files, notes and source code | Semantic search and Read text |

Each search starts from a fresh scan under the requested directory. Use the workspace ID returned by `workspaces` and a relative path. Use `.` for the shared root. For example, send the following arguments to `semantic_search` after replacing the workspace placeholder.

```json
{
  "workspace": "WORKSPACE_ID",
  "path": "travel",
  "query": "train tickets",
  "extension": "md",
  "limit": 3
}
```

Both `find_files` and `semantic_search` accept optional `extension`, `minBytes`, `maxBytes`, `modifiedSince` (UTC ISO timestamp), `offset` and `limit`. The limit ranges from 1 to 100 and defaults to 100 for file names and 20 for ranked results.

## Understand the results

- Semantic results contain relative paths and relevance scores. Higher scores rank first within that page. Exact filename matches take priority. The local BM25 ranking also uses words that occur together in strongly matching documents. It handles Unicode text and splits code names such as `parseWorkflow` and `parse_workflow`. It uses no external model or embedding service.
- The scan covers up to 3,000 entries, including directories, and has depth and time limits. Narrow the folder if scanning stops early. A semantic page covers up to 512 filtered candidates in path order. Use `nextOffset` as the next request's `offset` with the same filters. A new scan can shift pages if files change. Scores across pages are independent.
- `indexed` counts usable files, including `reused` entries. `skipped` counts candidates such as unreadable, binary or oversized files. Text files must be at most 256 KiB. PC Use samples the first 32 KiB and keeps up to 512 distinct terms per file. `truncated` counts files affected by either limit. Use short queries of up to 32 distinct terms. Extract PDFs or office documents separately.
- `partial` signals incomplete coverage or a limited result set. If `moreResults` is true, increase `limit` or narrow the filters to see additional hits from that page. Only one semantic search runs at a time per PC Use instance.

## Privacy and freshness

The in-memory cache holds up to 512 prepared file entries, isolated by connection, sign-in and workspace identity. Terms may contain sensitive words. No document text or index is saved to disk by this feature. The helper verifies the full file version on every search before reusing prepared terms, even if size and timestamp match. Large searches still read files from disk.

Entries expire after five minutes. Pausing clears the cache. Revoking access clears the affected entries. A cache hit never replaces Read permission or an approval. An assistant still receives the requested paths and scores, and can request file contents separately under its existing permissions.
