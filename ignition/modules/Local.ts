import { buildModule } from '@nomicfoundation/hardhat-ignition/modules';

export default buildModule('Local', (m) => {
  const token = m.contract('TestConfidentialUSD');
  const market = m.contract('SealedQuote', [token]);
  return { token, market };
});
