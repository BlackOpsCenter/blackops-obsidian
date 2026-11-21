# Contributing

Thanks for helping with the BlackOps Center plugin for Obsidian.

## Reporting a problem

Open an issue with what you did, what you expected and what happened, plus your Obsidian version and platform (desktop, iPhone, iPad, Android). Never paste your sign-in secret or anything from `data.json`.

## Making a change

1. Fork the repo and create a branch from `main`.
2. `npm ci`, then `npm run dev` to rebuild `main.js` on save. Link or copy the repo into a test vault at `.obsidian/plugins/blackops-center/` to try it.
3. Before opening a pull request, run `npm test`, `npm run lint` and `npm run build`; all three must pass.
4. Keep the plugin inside its folder: it should only read or change files under the BlackOps folder the user picked.
5. Add a line under a new heading in `CHANGELOG.md` for anything a user would notice.

## Releases

Maintainers bump the version with `npm version patch` (or `minor`), push `main`, then push a tag that matches the version, for example `git tag 0.1.2 && git push origin 0.1.2`. The release workflow builds, attests and drafts the GitHub release with notes from `CHANGELOG.md`.

## License

By contributing you agree that your work is released under the MIT license in `LICENSE`.
