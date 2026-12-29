/** Worker: turns a bitmap into a PNG and answers through the port that comes with it. */
addEventListener('message', async ({ data, ports: [reply] }: MessageEvent<ImageBitmap>) => {
  try {
    const canvas = new OffscreenCanvas(data.width, data.height)
    canvas.getContext('2d')!.drawImage(data, 0, 0)
    data.close()
    reply.postMessage(await canvas.convertToBlob())
  } catch {
    reply.postMessage(null)
  }
})
