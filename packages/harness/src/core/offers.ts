import { requireIdentifier } from './transaction.js';

export interface Offer {
  planId: string; mode: 'payment' | 'subscription'; priceId: string;
  /** Shown to the customer. The provider charges its own price object, so both must be kept equal by the product. */
  amountMinor: number; currency: 'BRL' | 'USD' | 'EUR'; interval?: 'month' | 'year';
  /** False keeps the plan valid for whoever already bought it and hides it from new buyers. */
  onSale: boolean;
}
/** Server-side source of prices. Clients choose a plan id, never a price. */
export class StaticOfferCatalog {
  private readonly offers = new Map<string, Readonly<Offer>>();
  constructor(offers: readonly Offer[]) {
    for (const offer of offers) {
      requireIdentifier(offer.planId, 'plan id'); requireIdentifier(offer.priceId, 'price id');
      if (this.offers.has(offer.planId)) throw new Error('duplicate offer: ' + offer.planId);
      if (!Number.isSafeInteger(offer.amountMinor) || offer.amountMinor < 0) throw new Error('invalid offer amount');
      if ((offer.mode === 'subscription') !== (offer.interval !== undefined)) throw new Error('only subscriptions have an interval');
      this.offers.set(offer.planId, Object.freeze({ ...offer }));
    }
  }
  /** Includes withdrawn offers, whose open sessions can still be paid. */
  byPrice(priceId: string): Readonly<Offer> | undefined { return [...this.offers.values()].find(x => x.priceId === priceId); }
  forSale(): Readonly<Offer>[] { return [...this.offers.values()].filter(x => x.onSale); }
  /** Throws for unknown or withdrawn offers. */
  requireForSale(planId: string): Readonly<Offer> {
    const offer = this.offers.get(planId);
    if (!offer?.onSale) throw new Error('offer is not for sale');
    return offer;
  }
}
