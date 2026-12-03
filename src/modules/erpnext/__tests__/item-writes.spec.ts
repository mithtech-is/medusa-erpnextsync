import { Modules } from "@medusajs/framework/utils"
import { describe, expect, it } from "vitest"
import erpnextModule from "../index"
import { itemResult, priceSetIdOf, withItemLock } from "../item-writes"

const Service: any = (erpnextModule as any).service
const tick = () => new Promise((r) => setTimeout(r, 2))
const plan = { action: "set", item_code: "ITEM-1", currency: "inr", amount: 250 }

/** Medusa's locking module: jobs under one key run one after another. */
function makeLocking() {
    const tail = new Map<string, Promise<unknown>>()
    return {
        execute: (key: string, job: () => Promise<any>) => {
            const run = (tail.get(key) ?? Promise.resolve()).then(job, job)
            tail.set(key, run.catch(() => undefined))
            return run
        },
    }
}

/** A store with one variant, where every call yields so that racing writers interleave. */
function makeStore(opts: { locking?: any; linked?: string[] } = {}) {
    const sets = new Map<string, any[]>((opts.linked ?? []).map((id) => [id, []]))
    const links: string[] = [...(opts.linked ?? [])]
    let n = 0
    const pricing = {
        createPriceSets: async () => {
            await tick()
            const id = `pset_${++n}`
            sets.set(id, [])
            return { id }
        },
        deletePriceSets: async (ids: string[]) => ids.forEach((id) => sets.delete(id)),
        listPrices: async ({ price_set_id }: any) => {
            await tick()
            return [...sets.get(price_set_id[0])!]
        },
        addPrices: async ({ priceSetId, prices }: any) => {
            await tick()
            sets.get(priceSetId)!.push(...prices.map((p: any) => ({ ...p, id: `price_${++n}` })))
        },
        updatePrices: async ([p]: any[]) => {
            for (const list of sets.values()) for (const row of list) if (row.id === p.id) row.amount = p.amount
        },
    }
    const link = {
        create: async (def: any) => {
            await tick()
            links.push(def[Modules.PRICING].price_set_id)
        },
    }
    const scope = {
        resolve: (key: string) => ({ [Modules.PRICING]: pricing, [Modules.LOCKING]: opts.locking, link })[key],
    }
    const self = Object.assign(Object.create(Service.prototype), {
        variantForItem: async () => {
            await tick()
            const rows = links.map((id) => ({ id }))
            return { id: "variant_1", sku: "ITEM-1", price_set: rows.length > 1 ? rows : rows[0] ?? null }
        },
    })
    return { self, scope, sets, links, link }
}

describe("two ERPNext events pricing the same Item at once", () => {
    it("make one price set with one price", async () => {
        const { self, scope, sets, links } = makeStore({ locking: makeLocking() })
        const results = await Promise.all([self.applyVariantPrice(scope, plan), self.applyVariantPrice(scope, plan)])
        expect(results.map((r) => r.action).sort()).toEqual(["created", "unchanged"])
        expect(links).toHaveLength(1)
        expect([...sets.values()]).toEqual([[expect.objectContaining({ amount: 250 })]])
    })

    it("would make two without the lock", async () => {
        const { self, scope, links } = makeStore()
        await Promise.all([self.applyVariantPrice(scope, plan), self.applyVariantPrice(scope, plan)])
        expect(links).toHaveLength(2)
    })
})

describe("a variant an older release left with two price sets", () => {
    it("has its first set written, and no third one made", async () => {
        const { self, scope, sets, links } = makeStore({ locking: makeLocking(), linked: ["pset_b", "pset_a"] })
        expect((await self.applyVariantPrice(scope, plan)).action).toBe("created")
        expect(links).toHaveLength(2)
        expect(sets.get("pset_a")).toHaveLength(1)
        expect(sets.get("pset_b")).toHaveLength(0)
    })
})

describe("a price set that cannot be linked", () => {
    it("is removed again, and the error still surfaces", async () => {
        const { self, scope, sets, link } = makeStore({ locking: makeLocking() })
        link.create = async () => {
            throw new Error("Cannot create multiple links between 'product' and 'pricing'")
        }
        await expect(self.applyVariantPrice(scope, plan)).rejects.toThrow("multiple links")
        expect(sets.size).toBe(0)
    })
})

describe("helpers", () => {
    it("priceSetIdOf reads one set, a list, and none", () => {
        expect(priceSetIdOf({ price_set: { id: "a" } })).toBe("a")
        expect(priceSetIdOf({ price_set: [{ id: "b" }, { id: "a" }] })).toBe("a")
        expect(priceSetIdOf({ price_set: null })).toBeNull()
        expect(priceSetIdOf({})).toBeNull()
    })

    it("itemResult turns one Item's error into its result", async () => {
        expect(await itemResult(async () => { throw new Error("boom") }, (e) => (e as Error).message)).toEqual({ ok: false, error: "boom" })
    })

    it("withItemLock lets different Items run side by side", async () => {
        const scope = { resolve: () => locking }
        const locking = makeLocking()
        const order: string[] = []
        await Promise.all([
            withItemLock(scope, "A", async () => { await tick(); await tick(); order.push("A") }),
            withItemLock(scope, "B", async () => { order.push("B") }),
        ])
        expect(order).toEqual(["B", "A"])
    })
})
