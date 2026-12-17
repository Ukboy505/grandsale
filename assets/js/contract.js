import {CONFIG,ABI,ERC20_ABI} from "./config.js";
export let readWeb3, contract, saleToken, saleTokenAddress, saleDecimals=18, saleSymbol="TEST";
let discoveredTokenAddresses=null,discoveredTokenAt=0;

// Callback-compatible Web3.js 1.10.4 JSON-RPC provider with endpoint failover.
class FailoverRpcProvider {
  constructor(urls){
    this.urls=[...new Set((urls||[]).filter(Boolean))];
    if(!this.urls.length) throw new Error("No Polygon Amoy RPC endpoints are configured.");
    this.activeIndex=0;
  }
  async requestRpc(payload){
    const errors=[];
    for(let offset=0;offset<this.urls.length;offset++){
      const index=(this.activeIndex+offset)%this.urls.length;
      const url=this.urls[index];
      try{
        const response=await fetch(url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload),cache:"no-store"});
        if(!response.ok) throw new Error(`HTTP ${response.status}`);
        const body=await response.json();
        if(!body || typeof body!=="object" || (!("result" in body) && !("error" in body))) throw new Error("Invalid JSON-RPC response");
        const rpcError=body.error;
        const retryable=rpcError && (rpcError.code===-32005 || rpcError.code===-32603 || /rate.?limit|temporar|unavailable|timeout|internal error/i.test(rpcError.message||""));
        if(retryable) throw new Error(rpcError.message||"RPC provider temporarily unavailable");
        this.activeIndex=index;
        return body;
      }catch(error){errors.push(`${url}: ${error.message||error}`);}
    }
    throw new Error("All Polygon Amoy RPC endpoints failed. "+errors.join(" | "));
  }
  send(payload,callback){this.requestRpc(payload).then(result=>callback(null,result),error=>callback(error));}
  sendAsync(payload,callback){this.send(payload,callback);}
  supportsSubscriptions(){return false;}
}

export async function initRead(){
  readWeb3=new Web3(new FailoverRpcProvider(CONFIG.rpcs||[CONFIG.rpc]));
  contract=new readWeb3.eth.Contract(ABI,CONFIG.contract);
  saleTokenAddress=await contract.methods.token().call();
  saleToken=new readWeb3.eth.Contract(ERC20_ABI,saleTokenAddress);
  try{saleDecimals=Number(await saleToken.methods.decimals().call());}catch{}
  try{saleSymbol=await saleToken.methods.symbol().call();}catch{}
  return {contract,saleToken};
}
export function tokenContract(address,web3=readWeb3){return new web3.eth.Contract(ERC20_ABI,address);}
// All state-changing calls must be sent through the injected wallet provider.
export function writeContract(web3){if(!web3)throw new Error("Connect a wallet before submitting a transaction.");return new web3.eth.Contract(ABI,CONFIG.contract);}
export async function getPaymentTokens(){
  const rows=[];
  let remembered=[];
  try{remembered=JSON.parse(localStorage.getItem("grandsale.paymentTokens")||"[]")}catch{}
  if(discoveredTokenAddresses===null||Date.now()-discoveredTokenAt>300000){
    discoveredTokenAddresses=[];discoveredTokenAt=Date.now();
    try{
      const events=await contract.getPastEvents("PaymentTokenAdded",{fromBlock:"earliest",toBlock:"latest"});
      discoveredTokenAddresses=events.map(e=>e.returnValues.paymentToken).filter(Boolean);
      const all=[...new Set([...remembered,...discoveredTokenAddresses])];
      try{localStorage.setItem("grandsale.paymentTokens",JSON.stringify(all))}catch{}
    }catch(e){console.warn("Could not enumerate PaymentTokenAdded events; using configured and locally remembered token addresses.",e.message)}
  }
  const registry=[...CONFIG.candidates,...remembered.map(address=>({address,symbol:"TOKEN",name:"Payment token",decimals:null})),...discoveredTokenAddresses.map(address=>({address,symbol:"TOKEN",name:"Payment token",decimals:null}))];
  const seen=new Set();
  for(const c of registry){
    const key=c.address.toLowerCase();if(seen.has(key))continue;seen.add(key);
    try{
      let accepted=false,rate="0",reward="0",totalRaised="0";
      try{accepted=!!(await contract.methods.isPaymentToken(c.address).call());if(accepted){[rate,reward]=await Promise.all([contract.methods.rates(c.address).call(),contract.methods.rewards(c.address).call()])}}catch{
        // Compatibility with the original GrandSale ABI, where paymentTokens(address)
        // returns { isAccepted, rate, reward, totalRaised } as a struct.
        const legacy=await contract.methods.paymentTokens(c.address).call();
        accepted=!!(legacy.isAccepted??legacy[0]);rate=legacy.rate??legacy[1]??"0";reward=legacy.reward??legacy[2]??"0";totalRaised=legacy.totalRaised??legacy[3]??"0";
      }
      if(!accepted)continue;
      let decimals=c.address.toLowerCase()===CONFIG.native.toLowerCase()?18:c.decimals??18;
      let symbol=c.symbol||"TOKEN",name=c.name||"Payment token";
      if(c.address.toLowerCase()!==CONFIG.native.toLowerCase()){
        const t=tokenContract(c.address);
        try{decimals=Number(await t.methods.decimals().call())}catch{}
        try{symbol=await t.methods.symbol().call()}catch{}
        try{name=await t.methods.name().call()}catch{}
      }
      rows.push({...c,decimals,symbol,name,rate,reward,totalRaised});
    }catch(e){console.warn("Payment token check failed",c.address,e.message)}
  }
  return rows;
}
export const fmt=(raw,dec=18,max=5)=>{try{return Number(Web3.utils.fromWei(raw,"ether") ).toLocaleString(undefined,{maximumFractionDigits:max})}catch{return "—"}};
export function fromUnits(value,decimals){if(!/^\d+(\.\d*)?$/.test(String(value).trim()))throw new Error("Enter a valid positive amount.");const [a,b=""]=String(value).trim().split(".");if(b.length>decimals)throw new Error(`Maximum ${decimals} decimal places.`);return BigInt(a+((b+"0".repeat(decimals)).slice(0,decimals)));}
export function toUnits(raw,decimals){const s=String(raw);const n=BigInt(s);const base=10n**BigInt(decimals);const whole=n/base;const fraction=(n%base).toString().padStart(decimals,"0").replace(/0+$/,"");return fraction?`${whole}.${fraction}`:String(whole);}
export async function inventory(){const b=await saleToken.methods.balanceOf(CONFIG.contract).call();return b;}
export async function saleState(){const [paused,owner,min]=await Promise.all([contract.methods.paused().call(),contract.methods.owner().call(),contract.methods.minBuyToReward().call()]);return {paused,owner,min};}
export async function deploymentBlock(){
  const receipt=await readWeb3.eth.getTransactionReceipt(CONFIG.deploymentTx);
  if(!receipt)throw new Error("Deployment transaction receipt unavailable; analytics cannot safely determine the deployment block.");
  return Number(receipt.blockNumber);
}