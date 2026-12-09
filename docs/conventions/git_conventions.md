# Git Commit and Branch Naming Conventions

Conventions for Git commit messages, branch names, and Pull Requests in `atom-effect`.

## 1. Commit Message Conventions

Follow **Conventional Commits**:

```text
<type>(<scope>): <subject>

[optional body]

[optional footer(s)]
```

### Commit Types

| Type | Description |
| :--- | :--- |
| `feat` | A new feature |
| `fix` | A bug fix |
| `refactor` | Code change that neither fixes a bug nor adds a feature |
| `test` | Adding missing tests or correcting existing tests |
| `docs` | Documentation only changes |
| `ci` | Changes to CI configuration files and scripts |
| `chore` | Other changes that don't modify `src` or `test` files |
| `style` | Changes that do not affect the meaning of the code |

### Scopes

Optional monorepo scope: `core`, `jquery`, `utils`, `configs`, or `root` (or omitted for project-wide changes).

### Subject Line Rules

1. **Length**: Keep under 72 characters.
2. **Imperative mood**: e.g. `fix(core): prevent duplicate dependency registration`.
3. **Lowercase start**: Start the subject with a lowercase letter.
4. **No trailing period**: Do not end the header with a period.

### Body and Footers (Optional)

- **Body**: Explain _what_ and _why_, not _how_.
- **Breaking Changes**: Append `!` after `<type>(<scope>)` or declare `BREAKING CHANGE:` in the footer.

## 2. Branch Naming Conventions

```text
<type>/<kebab-case-summary>
```

- `<type>`: Valid commit type (`feat`, `fix`, `refactor`, `test`, `docs`, `ci`, `chore`, `style`).
- `<kebab-case-summary>`: Short lowercase hyphen-separated summary (avoid generic names like `patch-1` or `dev`).

## 3. Pull Request (PR) and Merge Strategy

- **Merge Strategy**: **Squash and Merge** (all PR commits squash into one commit on `main`).
- **PR Title**: Must follow **Commit Message Conventions**, as it becomes the final squash commit header.
- **PR Description**: Follows `.github/PULL_REQUEST_TEMPLATE.md`.
