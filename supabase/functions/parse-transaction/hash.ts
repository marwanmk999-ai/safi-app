const hexOf = (bytes: ArrayBuffer): string => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("")

export const sha256Hex = async (text: string): Promise<string> => hexOf(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))
