# Third-party notices

The SDK package references these dependencies through npm. It does not bundle
their source or binaries. The paths below are relative to each installed
dependency. Check the corresponding notices if you bundle these components in
your own application.

| Package | Use | License | License file |
| --- | --- | --- | --- |
| [fflate](https://www.npmjs.com/package/fflate) 0.8.4 | Reading ZIP files | MIT | `LICENSE` |
| [undici](https://www.npmjs.com/package/undici) 7.30.5 | Node.js HTTP connections | MIT | `LICENSE` |
| [zod](https://www.npmjs.com/package/zod) 4.6.7 | API response validation | MIT | `LICENSE` |
| [@audio/encode-mp3](https://github.com/audiojs/encode/tree/main/packages/encode-mp3) 2.0.2 | On-demand MP3 encoder | MIT, LGPL-2.0-or-later and Apache-2.0 | `LICENSE` and the files listed below |
| [TypeScript](https://www.npmjs.com/package/typescript) 5.9.3 | Build only | Apache-2.0 | `LICENSE.txt` |

The MP3 encoder module includes additional components. Its npm package ships
separate notices for each one.

- [LAME](https://lame.sourceforge.io/) WebAssembly, LGPL-2.0-or-later. See `LICENSE.lame`.
- [wasm-media-encoders](https://github.com/arseneyr/wasm-media-encoders) 0.7.0, MIT. See `LICENSE.wasm-media-encoders`.
- [@swc/helpers](https://www.npmjs.com/package/@swc/helpers) 0.5.23, Apache-2.0. See `LICENSE.swc-helpers`.
