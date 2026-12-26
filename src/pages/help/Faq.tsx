import { useMemo, useState } from 'react';

interface Article {
  q: string;
  a: string;
  /** Numbered steps, shown under the answer */
  steps?: string[];
}

interface Section {
  id: string;
  title: string;
  icon: string;
  articles: Article[];
}

const SECTIONS: Section[] = [
  {
    id: 'getting-started',
    title: 'Getting Started & Access',
    icon: '🚀',
    articles: [
      {
        q: 'How do I log in to the POS terminal?',
        a: 'In a browser, sign in with your email and password. Staff go straight to the till for their own store. Managers choose Head Office or Till, and then the store. Opening a till signs that computer out of head office. On the installed Windows till, just type your PIN. On either one the till then asks for a PIN to say who is serving.',
      },
      {
        q: 'My PIN was rejected. What should I do?',
        a: 'Check you are typing the exact PIN set for your user account in Head Office (Setup → Users). PINs are unique within your company, and another company using the same digits makes no difference. After too many wrong PINs the till stops accepting them for a while to prevent guessing. Wait for the time shown, then try again.',
      },
      {
        q: 'How long should a PIN be?',
        a: 'Staff PINs are 4 to 8 digits. Manager and admin PINs must be at least 6 digits when they are set or changed, because they approve refunds and voids.',
      },
      {
        q: 'How do I change my PIN?',
        a: 'A tenant admin can update a user PIN from Head Office (Setup → Users → edit the user). PINs are stored salted and hashed; they are never shown in plain text.',
      },
      {
        q: 'How do I reset a forgotten password?',
        a: 'On the login page press Forgot Password and type the email you sign in with. If that email belongs to an active user, a link arrives within a few minutes. Open it, choose a new password, then sign in again: every other device is signed out. For safety the page shows the same message for every email, so if nothing arrives, check the junk folder, then ask your manager whether you are set up in Setup → Users.',
      },
      {
        q: 'I belong to several businesses. How do I pick which one to open?',
        a: 'After signing in you are shown the businesses you are a user of. Choose the one to open. You never see a business that has not added you, and each one is kept fully separate.',
      },
    ],
  },
  {
    id: 'till',
    title: 'The Till (Selling)',
    icon: '🧾',
    articles: [
      {
        q: 'How do I start a new sale?',
        a: 'From the terminal Home screen tap "New Sale", enter your staff PIN to open a basket tab, then scan a barcode or tap a product in the PLU grid. Every staff member can have their own basket tab so several colleagues can serve at once.',
      },
      {
        q: 'How do I weigh a product sold by weight?',
        a: 'Products marked "sold by weight" (uses_scale) open the Weigh Item window instead of being added directly. Connect the scale (see Peripherals), confirm a stable reading, and press Add to Basket. The price is calculated as price per kg × weight, and the weight becomes the line quantity.',
      },
      {
        q: 'Can I type numbers without a keyboard?',
        a: 'Yes. The till has on-screen keypads for PINs, typed weights, cash given, cash-up counts and floats, money taken out or put in, refund and goods-in quantities, cashback to use, and loyalty card numbers. A keyboard, barcode scanner and scale still work as before.',
        steps: [
          'Weight: the keypad is shown when no scale is set up. With a scale, tap the weight box to open it.',
          'Cash given: tap the box to clear it and open the keypad, or use Exact, 5, 10, 20 or 50.',
          'Cash-up: tap a note or coin box, then type how many.',
          'Loyalty card: press LC-, type the date, press the dash, then type the last numbers.',
        ],
      },
      {
        q: 'How do I apply a barcode scan?',
        a: 'Type or scan a barcode into the scan box at the top of the till. The system looks up the matching product (EAN) and adds it to the active basket. A customer\'s loyalty QR code can be scanned the same way once a basket is open.',
      },
      {
        q: 'How do discounts work?',
        a: 'A discount can be applied to a basket, but only when a loyalty card is attached to that basket. The discount is taken from the customer\'s cashback balance first, then the till works out any cashback the sale earns.',
      },
      {
        q: 'Which payment methods can I take?',
        a: 'Cash, Card, Contactless and Bank Transfer. For cash you enter the amount tendered and the till shows the change due. The receipt prints cash given and change. For card and contactless, take the payment on the card machine first, then confirm it on the till. The two are not linked.',
      },
      {
        q: 'Why was my sale rejected?',
        a: 'The server validates every sale before recording it. Common reasons: the total or a line price does not match the product\'s current price, a cash payment is short (cash given below the total), the staff PIN does not verify, or the basket is empty. Check the price list and the amount entered, then try again.',
      },
      {
        q: 'How do I print a receipt?',
        a: 'After a sale completes, the receipt window opens. "Print Receipt" sends the receipt to the configured ESC/POS printer when one is connected; in a browser without a connected printer, the normal print window opens. To print every receipt automatically, tick that option in Head Office under Setup, then Receipt. An earlier receipt can be printed again from Transactions with Reprint; it is marked COPY.',
      },
      {
        q: 'How do I print a price label for a weighed pack?',
        a: 'In the Weigh Item window, weigh the pack and press Print Label. The label shows the weight, price per kg, total, packed date, use-by date, ingredients and your store address. If scale label reading is switched on (Setup, then Scale Labels), it also has a barcode the till can scan at payment. The item is not added to the basket until it is scanned or you press Add to Basket.',
        steps: [
          'Once, at head office: open PLU, press Label beside the product and enter its ingredients, use-by days, storage and origin.',
          'Include meat percentages where the product needs them, for example Pork (85%).',
          'If you enter ingredients, allergens ticked on the product must be named in them, or the label will not print.',
          'Ingredients and use-by days are optional for food weighed while the customer waits.',
          'Press Print Label, then scan the label to add the item to the basket.',
          'Labels do not carry allergen information. Keep your allergen leaflet at the counter and your website page up to date.',
          'Choose a label printer or the receipt printer in Shelf Labels, under Scale price labels at the till.',
        ],
      },
      {
        q: 'How do I print shelf price labels?',
        a: 'At head office open Shelf Labels, or press Print Shelf Labels on the PLU or Inventory screen to start with the products listed there. Choose the store (its own prices are used), tick the products, pick a size and banner, then press Print. Add your logo, header line, colour and small print under Your branding and press Save Design.',
        steps: [
          'In the print window set scale to 100%, not fit to page, and margins to none.',
          'A4 sizes can be printed on plain paper or card and cut along the faint lines.',
          'Print new labels after any price change.',
        ],
      },
      {
        q: 'How do I refund a customer?',
        a: 'Refunds need the internet and a manager PIN.',
        steps: [
          'On the till open Transactions. Find the sale by date, or type the number printed after "Receipt" and press Find to Refund.',
          'Press Refund, then enter how much of each product to refund.',
          'Tick "Back on sale" only if the product can be sold again. That puts it back into stock.',
          'Choose the reason and how to give the money back. For a card, refund it on the card machine first.',
          'Press Refund and enter the manager PIN if asked. Cashback on the loyalty card is corrected by itself.',
        ],
      },
      {
        q: 'How do I cash up at the end of the day?',
        a: 'Each till is counted on its own. Cashing up needs the internet.',
        steps: [
          'On the till open Cash-up.',
          'Type how many of each note and coin are in the drawer.',
          'Check the difference. The till shows what should be there and whether you are over or short.',
          'Enter the float to leave for tomorrow. The till shows how much goes to the bank.',
          'Press Close Cash-up and enter your PIN.',
        ],
      },
      {
        q: 'I took cash out of the drawer for something. What do I do?',
        a: 'Open Cash-up, press Take Cash Out, enter the amount and what it was for. The end-of-day figures then allow for it. Use Put Cash In when you add change.',
      },
      {
        q: 'How do I check what allergens a product contains?',
        a: 'Press Allergens at the top of the till and search for the product. "None recorded" means nobody has listed any. It does not mean the product is safe. Head Office sets allergens in PLU, on each product.',
      },
      {
        q: 'How do I record the allergens in a product?',
        a: 'In Head Office open PLU, edit the product, tick its allergens and save. Take them from the product label or the supplier specification, never from memory, and check them again when a recipe or supplier changes.',
      },
      {
        q: 'How do I void a sale?',
        a: 'Open Transactions on the till, find the sale, press Void and then Void Sale to confirm. Staff need a manager to type their PIN. Stock and loyalty cashback go back to how they were. Voiding cancels the whole sale and needs the internet. To give back part of a sale, use Refund.',
      },
      {
        q: 'Why is there no Void button on a sale?',
        a: 'A sale cannot be voided once any part of it has been refunded, or if it is already void. Refunds cannot be voided either. To give back the rest of a partly refunded sale, use Refund.',
      },
      {
        q: 'How do I clear a basket?',
        a: 'Press the cross next to the name on the basket tab. If the basket has items, the till asks you to confirm with Clear Basket.',
      },
    ],
  },
  {
    id: 'stock',
    title: 'Stock & Goods In',
    icon: '📦',
    articles: [
      {
        q: 'How do I create a purchase order?',
        a: 'Go to Head Office → Purchase Orders → Create. Choose the store and supplier, expected delivery date, and line items with unit cost. You can also use "Suggestions" to auto-generate a draft based on recent sales, how often each product is delivered, stock and open orders.',
      },
      {
        q: 'Where do I see what each customer bought, the best sellers and how stores compare?',
        a: 'Reporting has Basket Details (every ticket line by line, with the number printed on the receipt), Top 25 Items by Quantity and Top 25 Items by Value. Each can be filtered by date and store and exported to CSV or PDF. The Dashboard shows the average basket, gross profit, a chart each for sales, cost of goods and profit by store, a store comparison and both top 25 lists for the period you choose.',
        steps: [
          'Average basket is the average value of a sale in the period, before refunds.',
          'Cost of goods uses the unit costs of deliveries received in Goods In, oldest first. Anything sold without a recorded delivery counts as no cost, and the Dashboard says how much that is.',
          'Gross profit is total sold less cost of goods. VAT is not taken off.',
          'Qty Sold adds units and kg together.',
        ],
      },
      {
        q: 'How are suggested order quantities worked out?',
        a: 'For each product: average daily sales over the last 4 weeks, multiplied by the days between its deliveries plus the supplier lead time, less what is in stock and already on order. The result is rounded up. Days between deliveries come from Goods In over the last 8 weeks; a product delivered fewer than twice is treated as weekly. No extra safety stock is added, so raise a quantity if you want a buffer.',
        steps: [
          'Set a preferred supplier, cost price and lead time in Setup, then Suppliers.',
          'Open Purchase Orders, choose the store and press Generate Suggestions.',
          'Qty Sold, In Stock, On Order and Lasts show why each product is there. The most urgent are first.',
          'Change a quantity, press the cross to remove a line, or use Add a product.',
          'Press Create Draft PO. Use View / Edit to change a draft line by line, then Finalize & Lock.',
          'Qty Sold and stock are shown on screen only. They are never on the PDF or print.',
          'Drafts and unfinished orders count as on order for 4 weeks. Keep stock figures and Goods In up to date so the suggestions stay right.',
        ],
      },
      {
        q: 'What does locking a purchase order do?',
        a: 'Locking turns a draft into an "ordered" PO with a PO number (format PO-YYYY-XXXXXX). Ordered POs are the ones the store can receive against on the terminal. A draft is kept per supplier and store, so re-opening continues where you left off.',
      },
      {
        q: 'How do I receive a delivery on the terminal?',
        a: 'Use Goods In on the terminal. It lists pending (ordered) purchase orders for your store. Enter the received quantity per line (capped at the remaining ordered amount), the delivered date, and confirm with your PIN. Inventory stock updates automatically and the PO moves to received or partially received.',
      },
      {
        q: 'How do I record batch numbers and use-by dates?',
        a: 'When you receive a delivery in Goods In, type the batch number and use-by date from the label next to each product. Head Office → Batches shows what is close to its date.',
      },
      {
        q: 'A supplier has recalled a batch. What do I do?',
        a: 'Head Office → Batches. Find the batch and press Trace to see how much of the product was sold while it was in the shop, and which loyalty customers bought it. Then press Withdraw and remove it from sale.',
      },
      {
        q: 'How does stock change automatically?',
        a: 'Inventory updates automatically with every sale (quantities deducted), every void (restored), and every goods-in receipt (stock added). Track current levels in Head Office → Inventory, where low stock (≤ 5) is highlighted.',
      },
    ],
  },
  {
    id: 'headoffice',
    title: 'Head Office',
    icon: '🏢',
    articles: [
      {
        q: 'How do I put our logo and messages on the receipt?',
        a: 'In Head Office open Setup, then Receipt. Each store can have a picture and up to 6 lines of text at the top and at the bottom.',
        steps: [
          'Choose the store.',
          'Type the header and footer text. A footer message replaces "Thank you for your custom!".',
          'Choose a PNG or JPG picture if you want one. It is made black and white, up to 384 by 160 dots, so a simple logo on a white background looks best.',
          'Check the preview, tick "Use this for all stores" if wanted, and press Save Receipt.',
          'Tills pick it up within a few minutes. Open the till again, or press Send now on the installed till, then print a test receipt.',
        ],
      },
      {
        q: 'How do I add a new product (PLU)?',
        a: 'Head Office → PLU → Add. Enter the PLU number (must be unique), name, category, VAT class, an optional EAN barcode, a head-office price, and per-store prices if they differ. Toggle "sold by weight" for scale products. Every change is recorded in the Logbook.',
      },
      {
        q: 'How do I add many products at once?',
        a: 'Head Office → PLU → Import from Spreadsheet. Download the template, fill it in with Excel or Google Sheets, save it as CSV and choose the file. You see any problems before anything is saved. A product number that already exists is updated.',
      },
      {
        q: 'Where do I see the cash-ups?',
        a: 'Head Office → Sales → Cash-ups lists every cash-up from every till, with the difference. Click one for the full figures. The Cash-ups and Refunds reports can be downloaded as PDF or CSV.',
      },
      {
        q: 'How do per-store prices work?',
        a: 'Each PLU has a head-office price plus optional per-store price columns. The till uses the store\'s own price when set, otherwise it falls back to the head-office price. Set them on the PLU edit screen.',
      },
      {
        q: 'How do I create a store or user?',
        a: 'Stores: Head Office → Stores. Users: Head Office → Users, where you can invite staff by email and set their role (admin or user), PIN, and assigned store. Admins have no fixed store and can open a till for any store after signing in.',
      },
      {
        q: 'How do suppliers and categories fit together?',
        a: 'Categories (Setup → Categories) organise products for the PLU grid and inventory filters. Suppliers (Setup → Suppliers) hold contact and bank details, and each supplier can be linked to products with cost price, lead time and a preferred flag — this feeds the purchase-order suggestions.',
      },
      {
        q: 'What is Item Sizing used for?',
        a: 'Item Sizing defines packing units (each or kg), units per pack and packs per case. These are used to calculate case totals and per-unit costs on purchase orders.',
      },
      {
        q: 'Where do I review sales across all stores?',
        a: 'Head Office → Sales Review lists every transaction across all stores with date, store and payment-method filters. Expand any row to see line items, discount, cash given/change and cashback earned. The Dashboard gives a summary with date-range presets.',
      },
    ],
  },
  {
    id: 'loyalty',
    title: 'Loyalty',
    icon: '💳',
    articles: [
      {
        q: 'How do customers sign up for a loyalty card?',
        a: 'Customers register on the public loyalty registration page (choose their business, then enter name, phone, email and postcode). The system issues a card number and starts them with a zero balance. Cards also appear in Head Office → Loyalty Cards.',
      },
      {
        q: 'How is cashback calculated?',
        a: 'One global cashback percentage (Setup → Cashback, default 5%) applies to all stores. On a sale with a loyalty card attached, the discount used is deducted from the card balance and cashback earned (total × percent) is added. Voiding a sale reverses both.',
      },
      {
        q: 'How do I attach a loyalty card at the till?',
        a: 'From the basket, attach the customer\'s card — scan their card QR or look up the card with your PIN. Only then can you apply a discount to the basket, and the sale earns cashback on their balance.',
      },
      {
        q: 'How do loyalty notifications work?',
        a: 'Create messages in Head Office → Loyalty Notifications, optionally targeting a single store. Sent messages appear on the till\'s notification bar for that store so staff can inform customers.',
      },
    ],
  },
  {
    id: 'devices',
    title: 'Setting Up Your Till and Devices',
    icon: '🖨️',
    articles: [
      {
        q: 'What do I need before I start?',
        a: 'Setting up takes three stages: choose your devices in Head Office, install the till, then connect the devices on the till. Have these ready:',
        steps: [
          'A Windows PC with internet access and permission to install apps.',
          'The till installer sent to you by Performa BI.',
          'A Head Office login (admin) and a staff PIN.',
          'Your scale, receipt printer, cash drawer and barcode scanner, plugged in and switched on.',
        ],
      },
      {
        q: 'Stage 1: How do I choose my devices in Head Office?',
        a: 'Do this once for each store.',
        steps: [
          'Sign in to Head Office and open Setup, then Devices.',
          'Pick the store at the top.',
          'Tick each device the store has: Weighing scale, Receipt printer, Cash drawer, Barcode scanner.',
          'Choose the model next to each one.',
          'Press Save Devices.',
        ],
      },
      {
        q: 'Stage 2: How do I install the till and link it to my store?',
        a: 'The till code works once and lasts 15 minutes, so install the app first.',
        steps: [
          'Run the installer on the shop PC. Windows may say the publisher is unknown. Continue only if the file came directly from Performa BI.',
          'Open Performa Till. It asks for a till code.',
          'In Head Office open Setup, then Devices. Pick the store, press Add Till, name the till and press Get Code.',
          'Type the code on the till and press Set Up Till.',
          'Enter your PIN. The bar at the top should say "Online. Everything is sent."',
        ],
      },
      {
        q: 'Stage 3: How do I connect the scale?',
        a: 'Connect the scale to the PC with its serial cable, or a USB-to-serial adapter. Set the scale to kilograms.',
        steps: [
          'On the till, open Devices.',
          'Put something on the scale and press Find My Scale.',
          'The live weight should appear and say "steady" when the item stops moving.',
          'If it is not found, choose the port yourself from the list next to the button.',
        ],
      },
      {
        q: 'Stage 3: How do I connect the receipt printer?',
        a: 'For a USB printer, first install its driver so it appears in Windows under Printers.',
        steps: [
          'On the till, open Devices and find Receipt printer.',
          'Choose how it is connected: USB (Windows printer), Serial cable (COM port) or Network (IP address).',
          'Choose the printer or port from the list, or type the IP address.',
          'Press Print Test. A short receipt should print with a £ sign on it.',
        ],
      },
      {
        q: 'Stage 3: How do I connect the cash drawer?',
        a: 'The drawer plugs into the receipt printer, not the PC, so get the printer working first. After that it opens by itself after every cash sale.',
        steps: [
          'Plug the drawer cable into the drawer socket on the back of the printer.',
          'On the till, open Devices and press Open Drawer.',
          'If it stays shut, go to Head Office, Setup, Devices and choose the "second connector" model instead.',
        ],
      },
      {
        q: 'Stage 3: How do I connect the barcode scanner?',
        a: 'Plug it into a USB port. It needs no setup. To check it, open Devices on the till, click the Scanner test box and scan any product. The number should appear.',
      },
      {
        q: 'How do I connect the card machine?',
        a: 'The card machine is not linked to the till. Take the payment on the card machine first, then choose Card or Contactless on the till and confirm once the machine says approved.',
      },
      {
        q: 'How do I make the till read labels from my counter scale?',
        a: 'Head Office → Setup → Scale Labels. Turn it on, choose the pattern your scale prints, then scan a real label into the test box. It should show the right product and price. The product number on the scale must match the PLU number in Head Office.',
      },
      {
        q: 'How do I update the till app?',
        a: 'When a new version is ready, "Update" appears in the bar at the top of the installed till. Finish any open baskets, then press it. The till closes and opens again by itself. Saved sales are kept.',
      },
      {
        q: 'How do I check that everything works?',
        a: 'Make one small test sale before you open:',
        steps: [
          'Start a sale and weigh a product. The weight should fill in by itself.',
          'Scan a product with a barcode.',
          'Pay with cash. The drawer should open.',
          'Print the receipt.',
          'Open Transactions and void the test sale. It asks for a manager PIN.',
        ],
      },
      {
        q: 'The scale is not found. What should I check?',
        a: 'Work through these in order:',
        steps: [
          'The scale is switched on and its cable is pushed in at both ends.',
          'The right model is chosen in Head Office, Setup, Devices.',
          'No other program on the PC is using the scale. Close it if so.',
          'If you use a USB-to-serial adapter, its driver is installed.',
          'If the till says the scale is set to pounds, change the scale to kilograms.',
          'You can keep selling in the meantime: type the weight in the Weigh Item window.',
        ],
      },
      {
        q: 'The printer does not print. What should I check?',
        a: 'Work through these in order:',
        steps: [
          'The printer is on, has paper and its lid is closed.',
          'For USB, Windows can print its own test page to it. If not, reinstall the driver.',
          'For network, the IP address is right and the PC is on the same network.',
          'For serial, the right COM port is chosen.',
          'You can print a missed receipt later: open Transactions, choose the sale and press Reprint.',
        ],
      },
      {
        q: 'I changed the devices in Head Office but the till has not updated',
        a: 'The till checks for changes every few minutes. To update it at once, press Send now in the bar at the top of the till.',
      },
      {
        q: 'What happens if the internet goes down?',
        a: 'The installed till keeps selling, weighing, printing and clocking staff in and out. Sales are saved on the PC and sent when the internet returns. Spending cashback, voids and Goods In need the internet. This applies to the installed till only, not the till in a web browser.',
      },
      {
        q: 'How do I move a till to a new PC?',
        a: 'Unsent sales stay on the old PC, so send them first.',
        steps: [
          'On the old till, press Send now and wait for "Online. Everything is sent."',
          'In Head Office open Setup, then Devices, and press Disconnect next to that till.',
          'Install the till on the new PC and link it with a new code from Add Till.',
        ],
      },
      {
        q: 'Can I use devices with the till in a web browser?',
        a: 'Partly. In Chrome or Edge, a scale or printer on a serial port can be linked from Devices with Connect Scale and Connect Printer. For USB or network printers, and to keep selling offline, use the installed till.',
      },
      {
        q: 'My scale or printer model is not in the list',
        a: 'Email Performa BI with the make and model. Once we add it, it appears in your list without installing anything again.',
      },
    ],
  },
  {
    id: 'clock',
    title: 'Clock & Checklists',
    icon: '⏰',
    articles: [
      {
        q: 'How do I clock in and out?',
        a: 'Open Clock on the terminal; it asks for your PIN, then shows your current status and recent shifts. Clock in records the start time for your store, clock out stamps the end time on the same shift. Times are stored in staff timesheets.',
      },
      {
        q: 'How do store checklists work?',
        a: 'The terminal Checklists screen shows the start-of-day list before noon and the end-of-day list from noon onward. Tasks are defined per store and type in Head Office → Setup → Store Checklists, with a sort order. Staff tick each task to complete the checklist.',
      },
    ],
  },
  {
    id: 'admin',
    title: 'Platform Admin',
    icon: '🛠️',
    articles: [
      {
        q: 'How do I create a new customer/tenant?',
        a: 'Log in as a super-admin, go to Admin → Tenants → Provision New Company. Enter the business name, plan, first store and main user. The system creates the company and emails an invite. If the main user already has a login, it opens the new company too.',
      },
      {
        q: 'How do I open a customer\'s Head Office to help them?',
        a: 'Admin → Tenants → choose the company → Open Head Office. Give a reason. Access lasts 60 minutes, and the company sees your name and reason in its Logbook. Everything you change is listed in Admin → Activity. Support staff can look but not change anything.',
      },
      {
        q: 'How do I prepare a company for a demonstration?',
        a: 'Admin → Tenants → choose the company. Tick "This is a demo company" and save, then press Load Demo Data. It replaces all sales in that company with 30 days of made-up ones. Only use it on a company with no real sales.',
      },
      {
        q: 'How do I back up a company?',
        a: 'Admin → Tenants → choose the company → Download Backup. The file holds everything except PINs and passwords, so store it safely. Restore Backup puts it into a new, empty company.',
      },
      {
        q: 'What are the subscription plans?',
        a: 'Plans define the maximum stores and users and the trial period for each customer. They are managed in Admin → Plans and chosen when you create or edit a company. A company at its limit cannot add more stores or users. When a trial ends, the company sees a notice, but its tills keep working.',
      },
      {
        q: 'How do I manage the platform team?',
        a: 'Admin → Team (Super Users) invites staff as super_admin or support. Super-admins can provision tenants and manage plans; support staff get access to the admin area with more limited powers. The platform team does not use tills; to help a company, use support access.',
      },
    ],
  },
];

export default function Faq() {
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return SECTIONS;
    return SECTIONS
      .map((section) => ({
        ...section,
        articles: section.articles.filter((a) =>
          a.q.toLowerCase().includes(q) ||
          a.a.toLowerCase().includes(q) ||
          a.steps?.some((step) => step.toLowerCase().includes(q)) ||
          section.title.toLowerCase().includes(q),
        ),
      }))
      .filter((section) => section.articles.length > 0);
  }, [query]);

  const totalArticles = SECTIONS.reduce((n, s) => n + s.articles.length, 0);
  const shownArticles = filtered.reduce((n, s) => n + s.articles.length, 0);

  return (
    <div className="page-content" style={{ maxWidth: '960px', margin: '0 auto', padding: '2rem 1.5rem' }}>
      <div className="page-header" style={{ marginBottom: '1.5rem' }}>
        <h1>FAQ & Support</h1>
        <p style={{ color: 'var(--text-muted)' }}>
          Help articles for the POS terminal and Head Office.
        </p>
      </div>

      <div style={{ marginBottom: '20px' }}>
        <input
          className="form-input"
          style={{ maxWidth: 420 }}
          placeholder="Search questions, keywords, sections…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {query.trim() && (
          <div style={{ marginTop: '6px', fontSize: '0.85rem', color: 'var(--text-muted)' }}>
            {shownArticles} of {totalArticles} articles match
          </div>
        )}
      </div>

      {filtered.length === 0 ? (
        <div className="card" style={{ padding: '32px', textAlign: 'center' }}>
          <div style={{ fontSize: '2rem', marginBottom: '12px' }}>🔍</div>
          <h3>No articles found</h3>
          <p style={{ color: 'var(--text-muted)', marginTop: '8px' }}>
            Try a different search term or clear the search box.
          </p>
        </div>
      ) : (
        filtered.map((section) => (
          <div key={section.id} className="card" style={{ marginBottom: '16px', padding: '20px' }}>
            <h3 style={{ marginBottom: '12px' }}>
              <span style={{ marginRight: '8px' }}>{section.icon}</span>
              {section.title}
            </h3>
            {section.articles.map((article, idx) => (
              <details
                key={`${section.id}-${idx}`}
                style={{
                  borderBottom: '1px solid var(--border-medium)',
                  padding: '10px 0',
                }}
              >
                <summary
                  style={{
                    cursor: 'pointer',
                    fontWeight: 600,
                    fontSize: '0.95rem',
                    listStyle: 'none',
                  }}
                >
                  <span style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span>{article.q}</span>
                    <span style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>▾</span>
                  </span>
                </summary>
                <p style={{ color: 'var(--text-muted)', marginTop: '10px', lineHeight: 1.6 }}>
                  {article.a}
                </p>
                {article.steps && (
                  <ol style={{ color: 'var(--text-muted)', margin: '8px 0 4px', paddingLeft: '24px', lineHeight: 1.7 }}>
                    {article.steps.map((step) => <li key={step}>{step}</li>)}
                  </ol>
                )}
              </details>
            ))}
          </div>
        ))
      )}

      <div className="card" style={{ textAlign: 'center', padding: '32px', marginTop: '8px', marginBottom: '2rem' }}>
        <div style={{ fontSize: '2rem', marginBottom: '12px' }}>📧</div>
        <h3>Still need help?</h3>
        <p style={{ color: 'var(--text-muted)', marginTop: '8px', marginBottom: '16px' }}>
          Contact our support team
        </p>
        <a
          href="mailto:info@performabi.com"
          className="btn btn-primary"
          style={{ display: 'inline-block', padding: '12px 32px', textDecoration: 'none' }}
        >
          Email Support
        </a>
      </div>
    </div>
  );
}