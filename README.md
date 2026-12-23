# Bundeshaus-Tabelle

A web table of all members of the Swiss National Council and Council of States: declared paid mandates, campaign money, motions filed and passed, vote attendance and speeches, for the whole term or any single month.

## Run it

    npm run crawl    # fetch fresh official data (Node 20 or newer, no key)
    npm run serve    # open http://localhost:4173

## Host it on GitHub Pages

1. Push this folder to a GitHub repository with the branch `main`.
2. In the repository open Settings, Pages, and set Source to "GitHub Actions".
3. Run the workflow "Update and publish" once. It then runs every Monday.

Any other static host works too: upload the `site` folder.

## AI research

Claude searches the web for mandates, promises and results missing from the official register. A finding is dropped unless its source appeared in the search results.

- Locally: `npm ci`, then `ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart`, then `npm run research -- --name Aeschi`
- On GitHub: add the repository secret `ANTHROPIC_API_KEY` and, under Settings, Actions, General, allow Actions to create pull requests. On the first of each month 10 members are researched and a pull request is opened. Nothing goes live until you merge it.
- In Claude Code: ask "research Thomas Aeschi" in this folder. `CLAUDE.md` holds the rules.

Research calls the Claude API and costs money per member. Try one with `--name` and check the cost in the Console before raising `--limit`.
