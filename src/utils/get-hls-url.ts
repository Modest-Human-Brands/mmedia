export default function (slug: string, deviceId: string): string {
  return `${import.meta.env.III_MMEDIA_CDN_HOST}/live/${slug}/${deviceId}/hls/master.m3u8`
}
