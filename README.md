# 歌词编辑 SDK · Lyrics Edit SDK

中文 · [English](README.en.md)

**[在线体验 ReSing Studio ↗](https://resing-studio.yinchaoyongxian.com/)**　[API 指南](javascript/README.md#直接调用接口)　[JavaScript / TypeScript 接入](javascript/README.md)

用音潮开放平台的歌词编辑 SDK，可以把歌里的一句「我把晚霞寄给你」改成「我把星光寄给你」。只需传入改好的整句，SDK 会找出变化的字词、预览重唱范围，并把生成的片段拼回原曲。

```js
const editor = await Editor.load(client, wav, lyrics)
await editor.replaceLine(1, '我把星光寄给你')
const editedWav = editor.exportWav()
```

行号从 0 开始。要先听后选，可用 `generateLine` 生成候选，试听后再调用 `accept`。工程、试听和撤销记录都由你的应用管理。

## 先试一下

- **试听换词效果**　打开 [ReSing Studio](https://resing-studio.yinchaoyongxian.com/)，在《极光海》上依次点「听原唱」和「听改后」，对比「极光海」和「星辰海」。
- **看代码如何工作**　运行下面的[离线示例](javascript/examples/offline.mjs)。它用纯音和模拟响应演示识别、分析、预览、生成和音频拼接，无需 API Key。示例会显示修改后的歌词和音高，你可以用纯音核对拼接位置。

使用 Node.js 22.13 或更高版本，在项目目录中安装 [GitHub Release v0.7.1](https://github.com/incho-ai-music/lyrics-edit-sdk/releases/tag/v0.7.1) 并运行示例。

```sh
npm install https://github.com/incho-ai-music/lyrics-edit-sdk/releases/download/v0.7.1/resing-sdk-0.7.1.tgz
node node_modules/@resing/sdk/examples/offline.mjs
```

## 从 v0.6 升级到 v0.7

v0.7 系列支持局部编辑接口的三字段音符格式。每个音符只含 `pitch`、`start_sec`、`end_sec`。请移除请求中的 `velocity` 和 `source`，包括值为 `null` 的字段。含旧音符字段的工程和备份无法直接打开。升级前请用旧版导出当前整曲和歌词，升级后重新分析。详见[修改音符](javascript/README.md#修改音符)。

## 接入自己的歌曲

JavaScript / TypeScript 包 `@resing/sdk` 支持 Node.js 和现代浏览器。当前版本通过 GitHub 分发，尚未发布到 npm。

[命令行示例](javascript/examples/replace-line.mjs)会请求真实服务。[局部编辑](https://platform.yinchaoyongxian.com/docs/guides/lyric-edit)目前免费，详见[计费说明](https://platform.yinchaoyongxian.com/docs/quickstart/billing)。

在服务端将 `PLATFORM_BASE_URL` 设为 `https://open.yinchaoyongxian.com/api/v1`，将[开放平台 API Key](https://platform.yinchaoyongxian.com/console/api-keys) 保存到 `PLATFORM_API_KEY`。浏览器应用通过自己的服务端转发请求。

准备 48 kHz 双声道 PCM16 WAV 和每行一句的 UTF-8 原词。在项目目录中运行以下命令，换掉第二句并导出整曲。输出路径必须尚不存在。

```sh
node node_modules/@resing/sdk/examples/replace-line.mjs song.wav lyrics.txt 1 '我把星光寄给你' edited.wav
```

遇到扩大重唱范围的建议，示例会先停下来供你确认。有关原词识别、多句修改、浏览器接入、错误处理和工程导出，见 [SDK 接入指南](javascript/README.md)。

## 开发与许可

从源码构建时，先克隆仓库，在 `javascript/` 中运行 `npm ci` 和 `npm test`，编译并执行[离线测试](javascript/tests/lyrics-edit.test.mjs)。仓库代码采用 [MIT 许可](LICENSE)，依赖许可见[第三方声明](javascript/THIRD_PARTY_NOTICES.md)。
