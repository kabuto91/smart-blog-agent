import { createHash } from "node:crypto"
import { prisma } from "./db/client"

export interface UploadData {
  id: string
  filename: string
  mimeType: string
  size: number
  data: string
  contentHash: string | null
  createdAt: Date
}

export const ALLOWED_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/svg+xml",
])

export const MAX_UPLOAD_SIZE = 5 * 1024 * 1024

/** 以解码后原始字节计算 SHA-256，避免 base64 编码差异影响去重 */
export function computeUploadHash(data: string): string {
  return createHash("sha256").update(Buffer.from(data, "base64")).digest("hex")
}

export async function saveUpload(
  filename: string,
  mimeType: string,
  data: string
): Promise<UploadData> {
  const contentHash = computeUploadHash(data)
  const existing = await prisma.upload.findFirst({ where: { contentHash } })
  if (existing) return existing
  const size = Buffer.byteLength(data, "base64")
  const upload = await prisma.upload.create({
    data: { filename, mimeType, size, data, contentHash },
  })
  return upload
}

export async function getUpload(id: string): Promise<UploadData | null> {
  const upload = await prisma.upload.findUnique({ where: { id } })
  return upload
}
