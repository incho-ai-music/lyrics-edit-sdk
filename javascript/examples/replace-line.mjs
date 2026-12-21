// Run in a trusted Node process. The input must be a 48 kHz stereo PCM16 WAV.
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { ConfirmationRequiredError, Editor, PlatformClient, ReSingError } from '@resing/sdk'

async function main() {
  const [audio, original, index, text, output] = process.argv.slice(2)
  const baseUrl = process.env.PLATFORM_BASE_URL
  const apiKey = process.env.PLATFORM_API_KEY
  if (!baseUrl || !apiKey) throw new Error('请配置 PLATFORM_BASE_URL 和 PLATFORM_API_KEY')
  if (!audio || !original || !/^\d+$/.test(index) || !text?.trim() || !output)
    throw new Error(
      '用法  node replace-line.mjs 原唱.wav 原词.txt 从零开始的行号 修改后的整句 输出.wav',
    )
  if (existsSync(output)) throw new Error('输出文件已存在，请换一个文件名')

  const client = new PlatformClient({ baseUrl, apiKey })
  const wav = new Blob([await readFile(audio)], { type: 'audio/wav' })
  const lyrics = (await readFile(original, 'utf8')).trim()
  const editor = await Editor.load(client, wav, lyrics)
  const originalVersion = editor.current
  const result = await editor.replaceLine(Number(index), text)
  if (result === originalVersion) console.log('唱词未变，直接导出原版')
  await writeFile(output, new Uint8Array(await editor.exportWav().arrayBuffer()), { flag: 'wx' })
  console.log('已保存整曲', output)
}

try {
  await main()
} catch (error) {
  if (error instanceof ConfirmationRequiredError) {
    const { option } = error
    console.error('需要确认，已在生成前停止', option.final_text, option.applied_word_range)
  } else if (error instanceof ReSingError) {
    console.error(error.stage, error.code, error.message, error.requestId ?? '')
  } else {
    console.error(error.message)
  }
  process.exitCode = 1
}
