# Lyrics Edit SDK

[中文](README.md) · English

**[Try ReSing Studio ↗](https://resing-studio.yinchaoyongxian.com/)**　[API guide (Chinese)](javascript/README.md#直接调用接口)　[JavaScript / TypeScript reference (Chinese)](javascript/README.md)

Change a word or a line in a recorded song with the Incho lyrics editing API. Provide the new line and the SDK finds the changed words, previews the affected range and stitches the new vocal excerpt into your song. Your application keeps the audio, version history and undo stack.

```js
const editor = await Editor.load(client, wav, lyrics)
await editor.replaceLine(1, 'I sent you the stars')
const editedWav = editor.exportWav()
```

Line numbers start at zero. To listen before applying a change, use `generateLine` to produce a candidate and call `accept` once you are happy with it.

## Try it

For a vocal comparison, open [ReSing Studio](https://resing-studio.yinchaoyongxian.com/). On the first song, choose “听原唱” to hear the original, then “听改后” to hear the edit.

For a walkthrough in code, run the [offline example](javascript/examples/offline.mjs) from [GitHub Release v0.7.1](https://github.com/incho-ai-music/lyrics-edit-sdk/releases/tag/v0.7.1) with Node.js 22.13+ and npm. It uses synthetic tones and mock responses to demonstrate transcription, alignment, preview, generation and audio replacement. It prints the new lyrics and the pitch change from 67 to 69. No API key is required. The tones illustrate the timing of the edit.

```sh
npm install https://github.com/incho-ai-music/lyrics-edit-sdk/releases/download/v0.7.1/resing-sdk-0.7.1.tgz
node node_modules/@resing/sdk/examples/offline.mjs
```

## Upgrading from v0.6 to v0.7

Version 0.7 uses the three-field note format. Each note contains only `pitch`, `start_sec` and `end_sec`. Remove `velocity` and `source` from requests, even when their values are `null`. For partial updates, send `note_index` and the fields you want to change. Projects and backups with the old note fields cannot be opened directly. Export the current WAV and lyrics with the older SDK before upgrading, then analyze them again.

## Edit your own song

The JavaScript and TypeScript package, `@resing/sdk`, supports Node.js and modern browsers. Install the package from GitHub Releases. It is not published on npm.

The [command-line example](javascript/examples/replace-line.mjs) makes live requests. [Lyrics editing](https://platform.yinchaoyongxian.com/docs/guides/lyric-edit) is currently free. See [pricing](https://platform.yinchaoyongxian.com/docs/quickstart/billing) for details.

On your server, set `PLATFORM_BASE_URL` to `https://open.yinchaoyongxian.com/api/v1` and store your [API key](https://platform.yinchaoyongxian.com/console/api-keys) in `PLATFORM_API_KEY`. Route browser requests through your server to keep the key private.

Prepare a 48 kHz stereo PCM16 WAV and a UTF-8 text file with one line per sung line, including repetitions. From your project directory, replace the second line and save the full track to a new file.

```sh
node node_modules/@resing/sdk/examples/replace-line.mjs song.wav lyrics.txt 1 'I sent you the stars' edited.wav
```

The example stops before generation if the service recommends expanding the edit. See the [SDK guide](javascript/README.md) for transcription, batch edits, browser integration, error handling and project export.

## Development and license

Clone the repository and run `npm ci` and `npm test` in `javascript/` to build the package and run the [offline tests](javascript/tests/lyrics-edit.test.mjs). The SDK is available under the [MIT License](LICENSE). See [third-party notices](javascript/THIRD_PARTY_NOTICES.md) for dependency licenses.
