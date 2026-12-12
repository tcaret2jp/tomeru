# Checking the public repository for secrets

Before each Release run this from the repository root. It must print nothing under "FOUND".

```bash
for p in 'ntn_[A-Za-z0-9]{10,}' 'secret_[A-Za-z0-9]{20,}' 'BEGIN [A-Z ]*PRIVATE KEY' '(AKIA|ghp_|xox[bp]-)[A-Za-z0-9]{10,}'; do
  git grep -nIE "$p" $(git rev-list --all) -- . ':!package-lock.json' && echo "FOUND: $p"
done
git ls-files | grep -iE 'token|secret|\.env|credential|config\.json|settings\.json|history\.json'
git log --all --format='%an <%ae>' | sort -u   # only the noreply identity
```

Also search for your own tailnet name and email address. Real ones must not appear; the mocks use `pi.example.ts.net`.
Notion database IDs are not secrets on their own (the API needs the token), but they are kept out of the code and tests anyway.
