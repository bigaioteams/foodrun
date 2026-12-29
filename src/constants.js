export const BASE_DEFAULT = "https://woolix.net";

export const BRANDS_BUILTIN = [
  { slug: "7now", name: "7NOW · 7-Eleven", mark: "7E", domain: "7-eleven.com", grad: ["#78be20", "#00b140"], fulfill: ["pickup", "delivery"], min: 15, max: 50, deal: "$10 off orders $15+", flat4: true, card: true },
  { slug: "fg", name: "Five Guys", mark: "FG", domain: "fiveguys.com", grad: ["#d01b1b", "#8a0f0f"], fulfill: ["pickup"], max: 90, deal: "80% off menu" },
  { slug: "rr", name: "Red Robin", mark: "RR", domain: "redrobin.com", grad: ["#c8102e", "#7a0a1c"], fulfill: ["pickup", "delivery"], max: 200, deal: "80% off menu" },
  { slug: "tsc", name: "Tropical Smoothie Cafe", mark: "TS", domain: "tropicalsmoothie.com", grad: ["#00a651", "#0077b6"], fulfill: ["pickup", "delivery"], max: 200, deal: "80% off menu" },
  { slug: "peets", name: "Peet's Coffee", mark: "PC", domain: "peets.com", grad: ["#632635", "#3d1721"], fulfill: ["pickup", "delivery"], max: 200, deal: "80% off menu" },
  { slug: "olgas", name: "Olga's Kitchen", mark: "OK", domain: "olgaskitchen.com", grad: ["#008473", "#00594e"], fulfill: ["pickup"], max: 100, deal: "80% off menu", note: "Counter pickup" },
  { slug: "aspencreek", name: "Aspen Creek Grill", mark: "AC", domain: "aspencreekgrill.com", grad: ["#b45309", "#78350f"], fulfill: ["curbside"], max: 100, deal: "80% off menu", curbside: true },
  { slug: "aspentap", name: "Aspen Tap House", mark: "AT", domain: "aspentaphouse.com", grad: ["#a16207", "#713f12"], fulfill: ["curbside"], max: 100, deal: "80% off menu", curbside: true },
  { slug: "bahia", name: "Bahia Bowls", mark: "BB", domain: "bahiabowls.com", grad: ["#f59e0b", "#d97706"], fulfill: ["pickup"], max: 100, deal: "80% off menu" },
  { slug: "mendocino", name: "Mendocino Farms", mark: "MF", domain: "mendocinofarms.com", grad: ["#15803d", "#14532d"], fulfill: ["pickup"], max: 100, deal: "80% off menu", note: "Counter pickup" },
];

export const DEMO_STORES = [
  { id: "121996", name: "Five Guys Bay Ridge", addr: "430 86th St", city: "Brooklyn", state: "NY", zip: "11209", distance: 0.9, pickup_available: true, can_deliver: false, is_open_now: true, pickup_available_time: "10:30 AM – 11:00 PM" },
  { id: "121997", name: "Five Guys Downtown", addr: "1 Main St", city: "Brooklyn", state: "NY", zip: "11201", distance: 2.4, pickup_available: true, can_deliver: true, supports_dispatch: true, minimum_delivery_order: 15, is_open_now: true, pickup_available_time: "10:30 AM – 11:00 PM" },
];

export const DEMO_MENU = {
  brand: "fiveguys",
  store_id: "121996",
  store_name: "Five Guys Bay Ridge",
  categories: [
    { name: "Dogs & Burgers", slug: "dogs-burgers", item_count: 3 },
    { name: "Sides", slug: "sides", item_count: 2 },
  ],
  items: [
    { product_id: "33175329", name: "Little Hamburger", description: "A smaller version of our classic burger.", cost: 8.99, calories: "540", category: "Dogs & Burgers", category_slug: "dogs-burgers" },
    { product_id: "33175330", name: "Classic Cheeseburger", description: "Our classic burger with American cheese.", cost: 11.49, calories: "760", category: "Dogs & Burgers", category_slug: "dogs-burgers" },
    { product_id: "33175331", name: "Peanut Blast", description: "Vanilla soft serve topped with roasted salted peanuts.", cost: 7.29, calories: "680", category: "Sides", category_slug: "sides" },
    { product_id: "33175332", name: "Loaded Cheese Fries", description: "Fries loaded with cheese, bacon and sour cream.", cost: 9.99, calories: "890", category: "Sides", category_slug: "sides" },
    { product_id: "33175333", name: "Milkshake — Chocolate", description: "Hand-spun chocolate milkshake.", cost: 8.49, calories: "720", category: "Sides", category_slug: "sides" },
  ],
};