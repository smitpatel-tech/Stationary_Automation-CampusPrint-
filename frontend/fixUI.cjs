const fs = require('fs');
const file = 'src/screens/manager/ManagerSettings.tsx';
let content = fs.readFileSync(file, 'utf8');
content = content.replace(/type="checkbox"/g, 'type="checkbox" style={{ width: \'auto\' }}');
fs.writeFileSync(file, content);
