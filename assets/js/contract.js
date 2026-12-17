import {CONFIG,ABI,ERC20_ABI} from "./config.js";
export let readWeb3, contract, saleToken, saleTokenAddress, saleDecimals=18, saleSymbol="TEST";
let discoveredTokenAddresses=null,discoveredTokenAt=0,tokenRowsCache=null,tokenRowsAt=0,discoveryPromise=null;

// Web3.js 1.x callback provider. Prefer the connected wallet's own RPC for
// reads when it is already on Amoy; otherwise use public endpoints with
// parallel failover after the active endpoint times out.
class FailoverRpcProvider {
  constructor(urls){
    this.urls=[...new Set((urls||[]).filter(Boolean))];
    if(!this.urls.length) throw new Error("No Polygon Amoy RPC endpoints are configured.");
    this.activeIndex=0;
    this.timeoutMs=5000;
  }
  async fetchFrom(url,payload){
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),this.timeoutMs);
    try{
      const response=await fetch(url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload),cache:"no-store",signal:controller.signal});
      if(!response.ok)throw new Error(`HTTP ${response.status}`);
      const body=await response.json();
      const valid=Array.isArray(payload)?Array.isArray(body):!!body&&typeof body==="object"&&("result" in body||"error" in body);
      if(!valid)throw new Error("Invalid JSON-RPC response");
      const errors=Array.isArray(body)?body.filter(x=>x?.error):body?.error?[body]:[];
      const retryable=errors.some(x=>x.error.code===-32005||x.error.code===-32603||/rate.?limit|temporar|unavailable|timeout|internal error|busy/i.test(x.error.message||""));
      if(retryable)throw new Error(errors.map(x=>x.error.message).join("; "));
      return body;
    }finally{clearTimeout(timer)}
  }
  async requestRpc(payload){
    const primary=this.urls[this.activeIndex];
    try{return await this.fetchFrom(primary,payload)}catch(primaryError){
      const alternatives=this.urls.map((url,index)=>({url,index})).filter(x=>x.index!==this.activeIndex);
      const errors=[`${primary}: ${primaryError.name==="AbortError"?"request timed out":primaryError.message||primaryError}`];
      if(!alternatives.length)throw new Error(errors.join(" | "));
      const attempts=alternatives.map(async({url,index})=>{
        try{const result=await this.fetchFrom(url,payload);return {result,index}}
        catch(error){errors.push(`${url}: ${error.name==="AbortError"?"request timed out":error.message||error}`);throw error}
      });
      try{const winner=await Promise.any(attempts);this.activeIndex=winner.index;return winner.result}
      catch{throw new Error("Polygon Amoy RPC endpoints are temporarily unavailable. The app will retry automatically. "+errors.join(" | "))}
    }
  }
  send(payload,callback){this.requestRpc(payload).then(result=>callback(null,result),error=>callback(error))}
  sendAsync(payload,callback){this.send(payload,callback)}
  supportsSubscriptions(){return false}
}

export async function initRead(){
  // When the user already has MetaMask/another injected wallet on Amoy, use
  // that provider for reads. This avoids making app initialization depend on
  // unrelated public RPC gateways that may be timing out in the user's region.
  let injectedOnSaleNetwork=false;
  if(window.ethereum){
    try{injectedOnSaleNetwork=Number(await window.ethereum.request({method:"eth_chainId"}))===CONFIG.chainId}catch{}
  }
  readWeb3=injectedOnSaleNetwork?new Web3(window.ethereum):new Web3(new FailoverRpcProvider(CONFIG.rpcs||[CONFIG.rpc]));
  const chain=Number(await readWeb3.eth.getChainId());
  if(chain!==CONFIG.chainId)throw new Error(`The configured read service is on chain ${chain}, not ${CONFIG.chainName} (${CONFIG.chainId}).`);
  const saleCode=await readWeb3.eth.getCode(CONFIG.contract);
  if(!saleCode||saleCode==="0x"||saleCode==="0x0")throw new Error("The configured GrandSale address has no deployed contract on Polygon Amoy. Check the deployment configuration.");
  contract=new readWeb3.eth.Contract(ABI,CONFIG.contract);
  const required=["owner","token","paused","minBuyToReward","rates","rewards","buyWithToken","buyWithNative"];
  for(const name of required)if(!contract.methods[name])throw new Error(`The configured ABI is missing the required ${name} method.`);
  saleTokenAddress=await contract.methods.token().call();
  if(!Web3.utils.isAddress(saleTokenAddress))throw new Error("The sale contract returned an invalid sale-token address.");
  if(CONFIG.saleTokenReference&&saleTokenAddress.toLowerCase()!==CONFIG.saleTokenReference.toLowerCase())throw new Error("The live GrandSale contract points to a different sale token than the configured deployment reference. Purchases have been disabled to prevent incorrect estimates.");
  const saleCodeToken=await readWeb3.eth.getCode(saleTokenAddress);
  if(!saleCodeToken||saleCodeToken==="0x"||saleCodeToken==="0x0")throw new Error("The sale-token address has no deployed token contract on Polygon Amoy.");
  saleToken=new readWeb3.eth.Contract(ERC20_ABI,saleTokenAddress);
  const [decimals,symbol]=await Promise.allSettled([saleToken.methods.decimals().call(),saleToken.methods.symbol().call()]);
  if(decimals.status!=="fulfilled")throw new Error("Unable to verify the sale token's decimal precision. The purchase calculator has been stopped to prevent incorrect amounts.");
  const verifiedDecimals=Number(decimals.value);
  if(!Number.isInteger(verifiedDecimals)||verifiedDecimals<0||verifiedDecimals>36)throw new Error("The sale token returned an invalid decimal precision.");
  saleDecimals=verifiedDecimals;
  if(symbol.status==="fulfilled"&&symbol.value)saleSymbol=String(symbol.value);
  return {contract,saleToken};
}
export function tokenContract(address,web3=readWeb3){if(!web3)throw new Error("The network connection is not ready.");return new web3.eth.Contract(ERC20_ABI,address)}
export function writeContract(web3){if(!web3)throw new Error("Connect a wallet before submitting a transaction.");return new web3.eth.Contract(ABI,CONFIG.contract)}

function readRemembered(){
  const values=[];
  for(const key of ["grandsale.paymentTokens","grandsale.discoveredPaymentTokens"]){
    try{const parsed=JSON.parse(localStorage.getItem(key)||"[]");if(Array.isArray(parsed))values.push(...parsed)}catch{}
  }
  return [...new Set(values.filter(a=>typeof a==="string"&&Web3.utils.isAddress(a)))];
}
async function discoverTokenAddresses(force=false,includeHistory=true){
  const remembered=readRemembered();
  if(includeHistory&&discoveredTokenAddresses===null&&!force){
    try{const cached=JSON.parse(localStorage.getItem("grandsale.discoveredPaymentTokens")||"null");if(Array.isArray(cached))discoveredTokenAddresses=cached.filter(a=>typeof a==="string"&&Web3.utils.isAddress(a))}catch{}
    if(discoveredTokenAddresses!==null)discoveredTokenAt=Date.now();
  }
  if(includeHistory&&(discoveredTokenAddresses===null||force||Date.now()-discoveredTokenAt>300000)){
    if(!discoveryPromise){
      discoveryPromise=(async()=>{
        try{
          const receipt=await readWeb3.eth.getTransactionReceipt(CONFIG.deploymentTx);
          if(!receipt)throw new Error("Deployment receipt is unavailable; historical token discovery was deferred.");
          const start=Number(receipt.blockNumber),latest=Number(await readWeb3.eth.getBlockNumber()),events=[];
          let cursor=start,span=2000;
          while(cursor<=latest){
            const end=Math.min(latest,cursor+span-1);
            try{events.push(...await contract.getPastEvents("PaymentTokenAdded",{fromBlock:cursor,toBlock:end}));cursor=end+1}
            catch(error){if(span>250){span=Math.max(250,Math.floor(span/2));continue}throw error}
          }
          discoveredTokenAddresses=events.map(e=>e.returnValues.paymentToken).filter(a=>typeof a==="string"&&Web3.utils.isAddress(a));
          try{localStorage.setItem("grandsale.discoveredPaymentTokens",JSON.stringify(discoveredTokenAddresses))}catch{}
        }catch(e){discoveredTokenAddresses=discoveredTokenAddresses||[];console.warn("Payment-token history is temporarily unavailable; using known token addresses.",e.message)}
        discoveredTokenAt=Date.now();
      })().finally(()=>{discoveryPromise=null});
    }
    await discoveryPromise;
  }
  const discovered=includeHistory?(discoveredTokenAddresses||[]):(discoveredTokenAddresses||[]);
  return [...new Set([...CONFIG.candidates.map(x=>x.address),...remembered,...discovered].filter(a=>Web3.utils.isAddress(a)).map(a=>a.toLowerCase()))];
}
async function mapLimit(items,limit,worker){const output=new Array(items.length);let cursor=0;await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{while(true){const i=cursor++;if(i>=items.length)return;output[i]=await worker(items[i],i)}}));return output}
async function inspectToken(address){
  const candidate=CONFIG.candidates.find(x=>x.address.toLowerCase()===address.toLowerCase())||{address,symbol:"TOKEN",name:"Payment token",decimals:null};
  try{
    let accepted=false,acceptedKnown=false,rate="0",reward="0",totalRaised="0";
    try{
      accepted=!!(await contract.methods.isPaymentToken(address).call());acceptedKnown=true;
      if(accepted)[rate,reward]=await Promise.all([contract.methods.rates(address).call(),contract.methods.rewards(address).call()]);
    }catch{
      const legacy=await contract.methods.paymentTokens(address).call();
      accepted=!!(legacy.isAccepted??legacy[0]);acceptedKnown=true;rate=legacy.rate??legacy[1]??"0";reward=legacy.reward??legacy[2]??"0";totalRaised=legacy.totalRaised??legacy[3]??"0";
    }
    const native=address.toLowerCase()===CONFIG.native.toLowerCase();
    let decimals=native?18:(Number.isInteger(candidate.decimals)?candidate.decimals:null);
    let symbol=candidate.symbol||"TOKEN",name=candidate.name||"Payment token";
    if(!native){
      const code=await readWeb3.eth.getCode(address);
      if(!code||code==="0x"||code==="0x0")throw new Error("No deployed token contract exists at this address on Polygon Amoy.");
      const t=tokenContract(address);
      const meta=await Promise.allSettled([t.methods.decimals().call(),t.methods.symbol().call(),t.methods.name().call()]);
      if(meta[0].status==="fulfilled")decimals=Number(meta[0].value);
      if(meta[1].status==="fulfilled"&&meta[1].value)symbol=String(meta[1].value);
      if(meta[2].status==="fulfilled"&&meta[2].value)name=String(meta[2].value);
    }
    if(!Number.isInteger(decimals)||decimals<0||decimals>36)throw new Error("Token decimals could not be verified.");
    return {...candidate,address,decimals,symbol,name,rate,reward,totalRaised,accepted};
  }catch(error){return {...candidate,address,accepted,acceptedKnown,metadataError:error.message}}
}
export async function getKnownPaymentAssets(force=false,includeHistory=true){
  const addresses=await discoverTokenAddresses(force,includeHistory);
  return mapLimit(addresses,3,inspectToken);
}
export async function getPaymentTokens(force=false){
  if(!force&&tokenRowsCache&&Date.now()-tokenRowsAt<45000)return tokenRowsCache;
  const rows=await getKnownPaymentAssets(force);
  tokenRowsCache=rows.filter(x=>x.accepted&&!x.metadataError);tokenRowsAt=Date.now();
  return tokenRowsCache;
}
export function invalidatePaymentTokenCache(){tokenRowsCache=null;tokenRowsAt=0;discoveredTokenAt=0;discoveredTokenAddresses=null}
export function fmt(raw,dec=18){try{return Number(toUnits(raw,dec)).toLocaleString(undefined,{maximumSignificantDigits:3})}catch{return "—"}}
export function fromUnits(value,decimals){const input=String(value).trim();if(!/^\d+(\.\d*)?$/.test(input))throw new Error("Enter a valid amount.");const [a,b=""]=input.split(".");if(b.length>decimals)throw new Error(`Maximum ${decimals} decimal places.`);return BigInt(a+((b+"0".repeat(decimals)).slice(0,decimals)))}
export function toUnits(raw,decimals){const n=BigInt(String(raw)),base=10n**BigInt(decimals),whole=n/base,fraction=(n%base).toString().padStart(decimals,"0").replace(/0+$/ ,"");return fraction?`${whole}.${fraction}`:String(whole)}
export async function inventory(){return saleToken.methods.balanceOf(CONFIG.contract).call()}
export async function saleState(){const [paused,owner,min]=await Promise.all([contract.methods.paused().call(),contract.methods.owner().call(),contract.methods.minBuyToReward().call()]);return {paused,owner,min}}
export async function deploymentBlock(){
  // Historical analytics may use the deployment receipt as an optional index
  // boundary. This is deliberately not part of app initialization or contract
  // authenticity checks. If the receipt endpoint is unavailable, use a cached
  // analytics checkpoint when present; otherwise report analytics unavailable.
  const receipt=await readWeb3.eth.getTransactionReceipt(CONFIG.deploymentTx);
  if(!receipt||!receipt.blockNumber)throw new Error("Historical analytics are temporarily unavailable because the deployment block could not be retrieved. Buying and wallet functions remain available.");
  return Number(receipt.blockNumber);
}
