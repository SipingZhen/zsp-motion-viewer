# 参与 ZSP Motion Viewer

项目公开源码，按[个人非商业许可](../LICENSE)提供。请只提交你有权在该许可下分享的原创修改。引用第三方代码、模型或动作时，请注明上游链接、版本、许可和改动，保留原始声明。未确认再分发权限时，请用自制小样例复现问题。

## 反馈与修改

- 普通问题可在 [Issues](https://github.com/SipingZhen/zsp-motion-viewer/issues) 反馈。请提供浏览器、操作系统、复现步骤和预期结果。安全问题请先阅读 [SECURITY.md](SECURITY.md)。
- 保持浏览器本地处理。不要把用户文件传到外部服务。界面文字请同时更新中英文，并在两种语言下检查。
- 每个 PR 尽量解决一个问题，说明改动和验证结果。修复缺陷时补充回归测试。提交前检查暂存差异和 Git 作者邮箱，公开提交会显示邮箱。
- 请勿提交私人模型、项目归档或含个人信息的截图。示例数据的位置和来源见[参考库](../references/README.md)。

## Local checks / 本地验证

Use Node.js 22.22.0 and npm 10.9.4 to reproduce the tested setup. Run from the repository root.

```sh
npm ci
npm run lint
npm test
npm run check:release
```

`check:release` 会执行类型检查，核对允许公开的静态文件，构建到 `dist/` 并检查许可声明。新增静态资源时，先确认来源和再分发权限，再更新 `scripts/check-release.mjs` 与 `scripts/licenses.mjs`。不要把私人文件放入 `public/`，即使 Git 已忽略它们，Vite 仍会提供这些文件。

For browser changes, follow the [browser test instructions](../README.en.md#verification-and-sources). 中文说明见[验证与来源](../README.md#验证与来源)。

## Contributing

The source is available under a [personal, non-commercial license](../LICENSE.en). Submit original changes only if you have the right to share them under these terms. For third-party material, document the source, revision, license, and changes. Keep upstream notices and use synthetic samples when redistribution rights are unclear.

- Include the OS, browser, reproduction steps, and expected result in [bug reports](https://github.com/SipingZhen/zsp-motion-viewer/issues). Follow [SECURITY.md](SECURITY.md) for security issues.
- Keep file processing local. Update both UI languages and test them. Describe the change and checks in your PR and add a regression test for bug fixes.
- Review staged changes and your Git author email before publishing. Keep personal data, private models, and exported sessions out of commits.
- The release check verifies types and public assets, builds the site, then checks the licenses. Review new assets before updating the release checks. Vite serves files under `public/` even when Git ignores them.
