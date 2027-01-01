// A browser write is not confirmed by receiving arbitrary JSON or HTTP 200.
export async function readUpdateReceipt(response, { id, readStatus } = {}) {
  if (!response.ok) throw new Error('Feed write did not return a successful status.');
  const row = await response.json();
  if (
    !row || !Number.isSafeInteger(row.id) || row.id < 1 ||
    (id !== undefined && row.id !== id) ||
    (readStatus !== undefined && row.read_status !== readStatus) ||
    typeof row.title !== 'string' || typeof row.category !== 'string' ||
    typeof row.markdown_content !== 'string' ||
    ![0, 1].includes(row.read_status) ||
    !Array.isArray(row.tags) || !row.tags.every(tag => typeof tag === 'string')
  ) {
    throw new Error('Feed write did not return the expected update.');
  }
  return row;
}

export async function requireDeletedUpdate(response) {
  if (!response.ok || (await response.json())?.success !== true) {
    throw new Error('The feed server did not confirm deletion.');
  }
}
