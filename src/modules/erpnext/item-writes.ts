import { Modules } from "@medusajs/framework/utils"

const LOCK_SECONDS = 30

/**
 * One stock or price write at a time per Item. ERPNext saves an Item and its
 * first Item Price together, so the Item webhook (which reads the new
 * product's price) and the Item Price webhook arrive together, while the pull
 * may be reading the same Item in the worker. Each looks for the variant's
 * price set before it makes one: two at once made two. Medusa's locking module
 * covers every process when it has a shared provider (Redis or Postgres).
 */
export async function withItemLock<T>(scope: any, itemCode: string, job: () => Promise<T>): Promise<T> {
    const locking: any = scope.resolve(Modules.LOCKING, { allowUnregistered: true })
    if (!locking?.execute) return await job()
    return await locking.execute(`erpnext:item:${itemCode}`, job, { timeout: LOCK_SECONDS })
}

/**
 * The price set a variant's base price lives in. A variant left with two by an
 * older release reads back as a list; the first one made (ids sort by time) is
 * used on every write, so the pair never drifts further apart.
 */
export function priceSetIdOf(variant: any): string | null {
    const sets: any[] = Array.isArray(variant?.price_set) ? variant.price_set : [variant?.price_set]
    const ids = sets.map((s) => s?.id).filter(Boolean).map(String).sort()
    return ids[0] ?? null
}

/** Run one Item's write inside a batch: a failure is that Item's result, not the end of the batch. */
export async function itemResult(job: () => Promise<any>, describe: (err: unknown) => string): Promise<any> {
    try {
        return await job()
    } catch (err) {
        return { ok: false, error: describe(err) }
    }
}
