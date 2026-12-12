# Git & CI/CD - Câu hỏi phỏng vấn

## 1. Git Workflow

### 1.1. Git Flow vs Trunk-Based

**Git Flow:**
```
main ──────────────────────────────────────►
  └── develop ─────────────────────────────►
        ├── feature/bundle-app ──────►(merge)
        ├── feature/digital-products ►(merge)
        └── release/1.0 ────►(merge to main + develop)
              └── hotfix/fix-webhook ►(merge to main + develop)
```

**Trunk-Based (recommended for CI/CD):**
```
main ──────────────────────────────────────►
  ├── short-lived feature branch (1-2 days max)
  └── short-lived feature branch
```

### 1.2. Rebase vs Merge

```bash
# Merge - creates merge commit, preserves history
git checkout main && git merge feature/new-api

# Rebase - linear history, cleaner log
git checkout feature/new-api && git rebase main

# Interactive rebase - squash commits
git rebase -i HEAD~3  # squash last 3 commits

# Golden rule: NEVER rebase shared/public branches
```

### 1.3. Useful Commands

```bash
# Cherry-pick specific commit
git cherry-pick abc1234

# Stash changes
git stash push -m "WIP: bundle feature"
git stash pop

# Reset types
git reset --soft HEAD~1   # Undo commit, keep staged
git reset --mixed HEAD~1  # Undo commit + unstage
git reset --hard HEAD~1   # Undo everything (DANGEROUS)

# Find bug with bisect
git bisect start
git bisect bad          # current commit is bad
git bisect good v1.0    # v1.0 was good
# Git will binary search for the bad commit
```

---

## 2. CI/CD Pipeline

### Typical Pipeline for Shopify App

```yaml
# .github/workflows/deploy.yml
name: Deploy
on:
  push:
    branches: [main]

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '20' }
      - run: npm ci
      - run: npm run lint
      - run: npm run test
      - run: npm run test:e2e

  deploy:
    needs: test
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm ci && npm run build
      - name: Deploy to EC2/ECS
        run: |
          # Deploy steps...
```

### Best Practices
1. **Automated testing** before merge
2. **Linting** (ESLint, Prettier)
3. **Environment variables** via secrets manager
4. **Blue-green deployment** for zero downtime
5. **Rollback strategy** - keep previous version ready
6. **Database migrations** run before app deployment
