# Lyrics Edit SDK

[中文](README.md) · English

**[Try ReSing Studio ↗](https://resing-studio-alpha.yinchaoyongxian.com/)**　[API guide (Chinese)](javascript/README.md#直接调用接口)　[JavaScript / TypeScript reference (Chinese)](javascript/README.md)

Change a word or a line in a recorded song with the Incho lyrics editing API. Provide the new line and the SDK finds the changed words, previews the affected range and stitches the new vocal excerpt into your song. Your application keeps the audio, version history and undo stack.

```js
const editor = await Editor.load(client, wav, lyrics)
await editor.replaceLine(1, 'I sent you the stars')
const editedWav = editor.exportWav()
```

Line numbers start at zero. To listen before applying a change, use `generateLine` to produce a candidate and call `accept` once you are happy with it.

## Try it

For a vocal comparison, open [ReSing Studio (alpha)](https://resing-studio-alpha.yinchaoyongxian.com/). On the first song, choose “听原唱” to hear the original, then “听改后” to hear the edit.

For a walkthrough in code, run the [offline example](javascript/examples/offline.mjs) from [GitHub Release v0.6.0](https://github.com/incho-ai-music/lyrics-edit-sdk/releases/tag/v0.6.0) with Node.js 22.13+ and npm. It uses synthetic tones and mock responses to demonstrate transcription, alignment, preview, generation and audio replacement. It prints the updated lyrics and needs no API key. The tones illustrate the timing of the edit.

```sh
npm install https://github.com/incho-ai-music/lyrics-edit-sdk/releases/download/v0.6.0/resing-sdk-0.6.0.tgz
node node_modules/@resing/sdk/examples/offline.mjs
```

## Edit your own song

The JavaScript and TypeScript package, `@resing/sdk`, supports Node.js and modern browsers. The first version is distributed through GitHub and is not yet available on npm.

The [command-line example](javascript/examples/replace-line.mjs) makes live requests. Lyrics editing is in testing. Configure `PLATFORM_BASE_URL` (including `/api/v1`) and a matching `PLATFORM_API_KEY` on a server with access to the API. Keep the key on your server and proxy browser requests through it. Use only audio you have permission to process.

Prepare a 48 kHz stereo PCM16 WAV and a UTF-8 text file with one line per sung line, including repetitions. From your project directory, replace the second line and save the full track to a new file.

```sh
node node_modules/@resing/sdk/examples/replace-line.mjs song.wav lyrics.txt 1 'I sent you the stars' edited.wav
```

The example stops before generation if the service recommends expanding the edit. See the [SDK guide](javascript/README.md) for transcription, batch edits, browser integration, error handling and project export.

## Development and license

Clone the repository and run `npm ci` and `npm test` in `javascript/` to build the package and run the [offline tests](javascript/tests/lyrics-edit.test.mjs). The SDK is available under the [MIT License](LICENSE). See [third-party notices](javascript/THIRD_PARTY_NOTICES.md) for dependency licenses.
