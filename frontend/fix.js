const fs = require('fs');
const file = 'src/screens/manager/ManagerDashboard.tsx';
let content = fs.readFileSync(file, 'utf8');
content = content.replace(/UPI Payment Pending:/g, "{o.payment_provider === 'pay_on_desk' ? 'Pay on Desk' : 'UPI Payment'} Pending:");
fs.writeFileSync(file, content);
