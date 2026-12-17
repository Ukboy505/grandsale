import {CONFIG} from "./config.js";
import {contract,fromUnits,toUnits,saleDecimals,saleSymbol,tokenContract} from "./contract.js";
import {wallet,paymentBalance,allowance,approve} from "./wallet.js";
export async function quote(amount,token){
 const raw=fromUnits(amount,token.decimals);
 const rate=BigInt(token.rate);
 const output=raw*rate;
 return {paymentRaw:raw.toString(),outputRaw:output.toString(),output:toUnits(output,saleDecimals)};
}
export async function approvePayment(token,amount){const raw=fromUnits(amount,token.decimals);return approve(token,raw);}
export async function purchase(amount,token){
 const q=await quote(amount,token);
 if(token.address===CONFIG.native){
   const tx=contract.methods.buyWithNative();
   return tx.send({from:wallet.account,value:q.paymentRaw});
 }
 const t=tokenContract(token.address,wallet.web3);
 const allow=BigInt(await t.methods.allowance(wallet.account,CONFIG.contract).call());
 if(allow<BigInt(q.paymentRaw))throw new Error("Insufficient allowance. Approve this payment token first.");
 return contract.methods.buyWithToken(token.address,q.paymentRaw).send({from:wallet.account});
}