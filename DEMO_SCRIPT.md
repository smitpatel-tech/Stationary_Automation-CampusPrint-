# CampusPrint — End-to-End Demo Script

This script walks through the entire CampusPrint workflow exactly as a student and the shop owner would experience it. It assumes you are running the app locally.

## Setup

1. **Start the Backend**
   ```powershell
   cd backend
   npm run dev
   ```

2. **Start the Frontend**
   ```powershell
   cd frontend
   npm run dev
   ```

3. **Start the Desktop Agent**
   ```powershell
   cd agent
   npm start
   ```

*(Keep all three terminals open.)*

---

## Part 1: Initial Shop Configuration (Owner)

1. Open **http://localhost:5173/manager** in a desktop browser.
2. Log in with password: `demo123`
3. Click on the **Printers** tab.
   - The desktop agent will have automatically reported your computer's native OS printers (e.g., `Microsoft Print to PDF` or actual physical printers).
   - They will have a **Needs Setup** badge.
4. Click **Edit** on `Microsoft Print to PDF` (or your preferred printer).
   - Check **Color**, **Duplex**, **Enabled**, and **Dry Run (Mock print)**.
   - Click **Save**.
5. Wait ~5 seconds and look at the Desktop Agent window. The printer's dot will turn green and say "Idle".
6. Click **Send Test Page** on the website. 
   - The desktop agent will briefly say "Printing TEST".
   - The website will say "✅ Test page printed successfully".

*(Optional: go to Settings and change the Payment Method to "Direct UPI" and enter a shop UPI ID).*

---

## Part 2: Placing an Order (Student)

1. Open **http://localhost:5173/** in a separate browser window (or incognito) to simulate a student's phone.
2. Sign in via the Google mock button. Complete the profile (Phone number).
3. Tap **Upload PDF** and select a dummy PDF from your computer.
4. On the options screen, leave it as B&W / Single-sided / 1 copy. 
5. Tap **Get Quote**.
6. The quote screen will show the estimated wait time and total price. Tap **Proceed to Payment**.
7. If the shop is using **Direct UPI**, the student will see a QR code. They scan it, tap "I've Paid", and enter a mock UTR number (e.g. `123456789`).
   - The student screen will now say "Awaiting Shop Confirmation".

---

## Part 3: Printing the Order (Agent & Shop)

1. Go back to the **Manager Dashboard** (http://localhost:5173/manager).
2. Look at the **Queue** tab. You will see a yellow "UPI Payment Pending" alert at the top.
3. Click **Confirm Payment**.
4. The moment you confirm it, the order moves into the **Live Queue** table with status `QUEUED`.
5. **Watch the Desktop Agent window:**
   - Within 2 seconds, the agent will claim the order.
   - The dot will turn orange and say "Printing XXXXX".
   - Because you checked "Dry Run", it won't actually print to paper, but it *will* write a receipt PDF to your temp folder and mark the order as complete.
6. The desktop agent goes back to "Idle".
7. Look at the **Student Screen**: It will instantly change to green `READY` and say "Your prints are ready for pickup!".
8. Look at the **Manager Dashboard**: The queue table will show the order as `READY` and display the name of the printer that printed it.

---

## Part 4: Reviewing Stats

1. Click on the **Stats** tab in the manager dashboard.
2. You will see 1 total order, the revenue collected, and the breakdown of which printer did the work and which payment method was used.

🎉 **Demo Complete!**
