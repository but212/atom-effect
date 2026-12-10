# Markdown Styling & Structure Conventions

Markdown conventions aligned with `.markdownlint.json` (`MD013` disabled, `MD024` `siblings_only`).

## 1. Headings

- Single `#` title at the top of the file (`MD025`, `MD041`).
- Sequential ATX levels (`#` → `##` → `###`) with one space after `#` and no skipped levels (`MD001`, `MD018`, `MD019`).
- No trailing punctuation in headings (`MD026`).
- Surround headings with a single blank line (`MD022`).

## 2. Lists & Tables

- Use `-` for unordered lists (`MD004`) and sequential numbers (`1.`, `2.`, `3.`) for ordered lists (`MD029`).
- Nest with consistent 2- or 4-space indentation (`MD005`, `MD007`).
- Surround lists and GFM tables with blank lines (`MD032`).
- Align table columns in the delimiter row (`:---`, `---:`, `:---:`).

## 3. Code Blocks & Alerts

- Specify a language on every fenced code block (`MD040`) and surround blocks with blank lines (`MD031`).
- Omit `$` or `>` prompts in CLI code blocks unless command output follows immediately (`MD014`).
- Use GitHub-style alerts (`[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`) instead of `> **Note**: ...`.

## 4. Internal File Links

- Use relative paths (not absolute GitHub URLs) for in-repo links.
- Do not wrap link text in backticks (e.g., `[README.md](../../README.md)`, not `` [`README.md`](../../README.md) ``).
