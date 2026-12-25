import { buildModule } from '@nomicfoundation/hardhat-ignition/modules';

const CUSDC_MOCK = '0xbD875FBC6048461f703691793049Da082CeF9e78';

export default buildModule('BscTestnet', (m) => ({ market: m.contract('SealedQuote', [CUSDC_MOCK]) }));
