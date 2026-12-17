import {CONFIG} from "./config.js";
import {initRead,contract,saleToken,saleTokenAddress,saleDecimals,saleSymbol,getKnownPaymentAssets,inventory,toUnits,fromUnits,readWeb3,tokenContract} from "./contract.js";
import {wallet,connectWallet,changeWallet,switchToSaleNetwork,verifyOwner,bindWalletEvents,resetWallet,paymentBalance,allowance,chainLabel} from "./wallet.js";
import {quote,paymentForSaleAmount,purchase,approvePayment} from "./purchases.js";
import {loadAnalytics} from "./analytics.js";
import {renderSalesChart} from "./charts.js";
import {renderActivity,short} from "./activity.js";
import {populateAdmin,bindAdmin} from "./admin.js";
let tokens=[],knownAssets=[],selected=null,analytics=null,refreshTimer=null,ownerCheckSeq=0,readReady=false,refreshing=false,refreshQueued=false,salePaused=true,saleInventoryRaw=0n,balanceRefreshSeq=0,lastAdminRefresh=0,walletEventVersion=0,chartLoadPromise=null,web3LoadPromise=null;
const balances=new Map();
const $=id=>document.getElementById(id);
const fmt=(n,max=6)=>Number(n).toLocaleString(undefined,{maximumFractionDigits:max});
async function settledInBatches(items,batchSize,worker){const results=[];for(let i=0;i<items.length;i+=batchSize)results.push(...await Promise.allSettled(items.slice(i,i+batchSize).map(worker)));return results;}
function toast(msg,error=false){const n=document.createElement("div");n.className="toast"+(error?" error":"");n.textContent=msg;$("toast-region").append(n);setTimeout(()=>n.remove(),5000)}
function userActivityKey(account=wallet.account){return account?`grandsale.activity.${CONFIG.contract.toLowerCase()}.${account.toLowerCase()}`:null}
function renderUserActivity(){const key=userActivityKey();if(!key){renderActivity("user-activity",[],"Connect your wallet to view recent activity.");return}try{const items=JSON.parse(localStorage.getItem(key)||"[]");renderActivity("user-activity",Array.isArray(items)?items:[],"Your purchases, approvals and transfers will appear here.")}catch{renderActivity("user-activity",[],"Your purchases, approvals and transfers will appear here.")}}
function recordUserActivity(item,account=wallet.account){const key=userActivityKey(account);if(!key||!item?.tx)return;try{const existing=JSON.parse(localStorage.getItem(key)||"[]"),items=Array.isArray(existing)?existing:[];items.push({...item,at:Date.now()});localStorage.setItem(key,JSON.stringify(items.slice(-25)))}catch{}renderUserActivity()}
function showNotice(msg){$("notice").textContent=msg;$("notice").classList.remove("hidden")}
function clearNotice(){$("notice").classList.add("hidden")}
function networkUI(){const label=chainLabel(wallet.chainId);$("connected-chain").textContent=wallet.account?label:"Polygon Amoy";$("connected-chain-id").textContent=`Chain ID ${wallet.account?wallet.chainId:CONFIG.chainId}`;$("connected-chain").title=wallet.account?`Connected network · Chain ID ${wallet.chainId}`:"Sale network · Polygon Amoy · Chain ID 80002";$("sidebar-network").textContent=wallet.account?label:"Polygon Amoy";$("chain-chip").classList.toggle("unsupported",!!wallet.account&&wallet.chainId!==CONFIG.chainId);$("switch-chain").classList.toggle("hidden",!wallet.account||wallet.chainId===CONFIG.chainId);$("change-wallet").classList.toggle("hidden",!wallet.account);$("wallet-button").textContent=wallet.account?short(wallet.account):"Connect wallet"}
function showView(name){if(name==="admin"&&!wallet.isOwner)name="user";document.querySelectorAll(".view").forEach(v=>v.classList.add("hidden"));$("view-"+name).classList.remove("hidden");document.querySelectorAll(".nav-link").forEach(b=>b.classList.toggle("active",b.dataset.view===name));$("page-title").textContent=({user:"Buy tokens",overview:"Sale overview",admin:"Admin workspace"})[name]}
function setOwnerNav(){document.querySelector(".admin-nav").classList.toggle("hidden",!wallet.isOwner);networkUI();if(!wallet.isOwner&&document.querySelector(".nav-link.active")?.dataset.view==="admin")showView("user")}
async function checkOwnerRace(){const seq=++ownerCheckSeq,account=wallet.account,chain=wallet.chainId;const result=await verifyOwner();if(seq!==ownerCheckSeq||account!==wallet.account||chain!==wallet.chainId)return false;setOwnerNav();return result}
async function refreshSale(){
 const [paused,bal]=await Promise.all([contract.methods.paused().call(),inventory()]);
 salePaused=!!paused;saleInventoryRaw=BigInt(bal);
 $("sale-status").textContent=salePaused?"Sale paused":"Sale active";
 $("sale-status").classList.toggle("paused",salePaused);
 $("sale-state").textContent=salePaused?"Paused":"Active";
 $("inventory").textContent=`${fmt(toUnits(bal,saleDecimals))} ${saleSymbol}`;
 $("overview-inventory").textContent=`${fmt(toUnits(bal,saleDecimals))} ${saleSymbol}`;
 $("contract-short").textContent=short(CONFIG.contract);
 $("token-short").textContent=short(saleTokenAddress);
 $("sale-symbol-label").textContent=saleSymbol;
 $("receive-symbol").textContent=saleSymbol;
 await updateEstimate(false);
}

async function refreshSaleWalletBalance(){
 if(!wallet.account||wallet.chainId!==CONFIG.chainId){$("sale-wallet-balance").textContent="Connect on Polygon Amoy";return}
 const account=wallet.account.toLowerCase();
 try{const raw=await saleToken.methods.balanceOf(account).call();if(wallet.account?.toLowerCase()!==account||wallet.chainId!==CONFIG.chainId)return;$("sale-wallet-balance").textContent=`${fmt(toUnits(raw,saleDecimals))} ${saleSymbol}`}
 catch(error){if(wallet.account?.toLowerCase()===account)$("sale-wallet-balance").textContent="Balance unavailable"}
}
async function addSaleTokenToWallet(){if(!wallet.account||!window.ethereum)throw new Error("Connect your wallet first.");const symbol=saleSymbol,decimals=saleDecimals;await window.ethereum.request({method:"wallet_watchAsset",params:{type:"ERC20",options:{address:saleTokenAddress,symbol,decimals}}});toast(`${symbol} token added to wallet.`)}
async function sendSaleTokens(){
 const button=$("send-tokens");if(button.disabled)return;const original=button.textContent;button.disabled=true;button.textContent="Confirm in wallet…";
 try{
  if(!wallet.account||wallet.chainId!==CONFIG.chainId)throw new Error("Connect your wallet to Polygon Amoy first.");
  const account=wallet.account,to=$("send-recipient").value.trim(),amount=$("send-amount").value;
  if(!Web3.utils.isAddress(to)||to.toLowerCase()==="0x0000000000000000000000000000000000000000")throw new Error("Enter a valid recipient wallet address.");
  const raw=fromUnits(amount,saleDecimals);if(raw<=0n)throw new Error("Enter an amount greater than zero.");
  const bal=BigInt(await saleToken.methods.balanceOf(wallet.account).call());if(raw>bal)throw new Error("Insufficient sale-token balance.");
  const txToken=tokenContract(saleTokenAddress,wallet.web3),receipt=await txToken.methods.transfer(to,raw.toString()).send({from:wallet.account});
  $("send-amount").value="";await refreshSaleWalletBalance();balances.clear();await updatePaymentState(true);toast("Sale-token transfer confirmed.");
  recordUserActivity({tx:receipt.transactionHash,title:"Sale tokens transferred",detail:`${amount} ${saleSymbol} to ${short(to)}`},account);
 }catch(error){toast(error.message||"Token transfer failed.",true)}
 finally{button.disabled=false;button.textContent=original}
}
async function refreshPaymentTokens(force=false,includeHistory=false){
 const previous=$("payment-token").value||selected?.address;
 const fetched=await getKnownPaymentAssets(force,includeHistory);
 const merged=new Map(fetched.map(token=>[token.address.toLowerCase(),token]));
 for(const priorToken of knownAssets){const fresh=merged.get(priorToken.address.toLowerCase());if(!fresh||(fresh.metadataError&&(!fresh.acceptedKnown||fresh.accepted)))merged.set(priorToken.address.toLowerCase(),priorToken)}
 knownAssets=[...merged.values()].filter(token=>!token.metadataError);tokens=knownAssets.filter(t=>t.accepted);
 const sel=$("payment-token");sel.replaceChildren();
 for(const t of tokens)sel.add(new Option(`${t.symbol} · ${t.name}`,t.address));
 selected=tokens.find(t=>t.address.toLowerCase()===String(previous||"").toLowerCase())||tokens[0]||null;
 if(selected)sel.value=selected.address;
 if(!selected){sel.add(new Option("No payment methods currently available", ""));$("pay-amount").value="";$("receive-amount").value="";$("allowance-row").classList.add("hidden");$("buy-button").disabled=true;$("buy-button").textContent="No payment methods available";await updateEstimate(false);return}
 if(previous&&previous.toLowerCase()!==selected.address.toLowerCase()){$("pay-amount").value="";$("receive-amount").value="";$("amount-slider").value="0"}
 $("pay-symbol").textContent=selected.symbol;$("receive-symbol").textContent=saleSymbol;await updateEstimate(false);
}
function selectedToken(){const address=$("payment-token").value;return tokens.find(t=>t.address.toLowerCase()===address.toLowerCase())||selected}
function balanceEntry(token){return balances.get(token.address.toLowerCase())||null}
function maxSpendableRaw(token){const entry=balanceEntry(token);if(!entry||entry.raw===null)return 0n;const raw=entry.raw;if(token.address.toLowerCase()===CONFIG.native.toLowerCase()){const reserve=10n**16n;return raw>reserve?raw-reserve:0n}return raw}
function balanceTokens(){
 const assets=[...knownAssets,...tokens],native=CONFIG.candidates.find(token=>token.address.toLowerCase()===CONFIG.native.toLowerCase());
 if(native&&!assets.some(token=>token.address.toLowerCase()===CONFIG.native.toLowerCase()))assets.unshift(native);
 return [...new Map(assets.map(token=>[token.address.toLowerCase(),token])).values()];
}
async function refreshAllPaymentBalances(){
 if(!wallet.account||wallet.chainId!==CONFIG.chainId)return;
 const account=wallet.account.toLowerCase(),seq=++balanceRefreshSeq,assets=balanceTokens();
 const results=await settledInBatches(assets,4,async t=>({raw:BigInt(await paymentBalance(t))}));
 if(seq!==balanceRefreshSeq||wallet.account?.toLowerCase()!==account||wallet.chainId!==CONFIG.chainId)return;
 results.forEach((result,index)=>{
  const key=assets[index].address.toLowerCase();
  if(result.status==="fulfilled")balances.set(key,{raw:result.value.raw,error:null,updatedAt:Date.now()});
  else balances.set(key,{raw:null,error:result.reason?.message||"Balance request failed",updatedAt:Date.now()});
 });
 renderPaymentBalanceList();
}
function renderPaymentBalanceList(){
 const host=$("payment-balance-list");if(!host)return;
 if(!wallet.account||wallet.chainId!==CONFIG.chainId){host.textContent="Connect on Polygon Amoy to view your wallet balances.";return}
 host.replaceChildren();
 balanceTokens().forEach(token=>{const entry=balanceEntry(token),item=document.createElement("span");item.className="balance-chip";item.textContent=!entry||entry.raw===null?`${token.symbol} unavailable`:`${token.symbol} ${fmt(toUnits(entry.raw,token.decimals),5)}${token.accepted===false?" · not accepted":""}`;item.title=entry?.error||`${token.name} balance in your connected wallet on Polygon Amoy${token.accepted===false?". This token is not currently accepted for purchases.":""}`;host.append(item)});
}
async function updatePaymentState(refreshBalance=true){
 selected=selectedToken();if(!selected)return;
 $("pay-symbol").textContent=selected.symbol;$("receive-symbol").textContent=saleSymbol;
 $("reward-estimate").textContent=Number(selected.reward||0)>0?`Configured reward: ${selected.reward}% · eligibility is determined by the sale rules.`:"No additional reward is currently configured for this payment method.";
 const balanceButton=$("payment-balance"),maxButton=$("max-button"),slider=$("amount-slider");
 balanceButton.textContent="Balance: loading…";
 const supported=!!wallet.account&&wallet.chainId===CONFIG.chainId;
 if(supported){
  if(refreshBalance||!balanceEntry(selected))await refreshAllPaymentBalances();
  const entry=balanceEntry(selected);
  if(!entry||entry.raw===null){
   balanceButton.textContent="Balance unavailable · Retry";
   balanceButton.dataset.balanceError=entry?.error||"Balance could not be loaded.";
   balanceButton.dataset.max="";maxButton.disabled=true;slider.disabled=true;document.querySelectorAll("[data-percent]").forEach(button=>button.disabled=true);
   $("slider-max-label").textContent="Balance could not be loaded";
  }else{
   const raw=entry.raw,display=toUnits(raw,selected.decimals),spendable=maxSpendableRaw(selected);
   balanceButton.textContent=`Balance: ${fmt(display,6)} ${selected.symbol}`;
   balanceButton.dataset.max=toUnits(spendable,selected.decimals);balanceButton.dataset.balanceError="";
   maxButton.disabled=spendable<=0n;slider.disabled=spendable<=0n;document.querySelectorAll("[data-percent]").forEach(button=>button.disabled=spendable<=0n);
   $("slider-max-label").textContent=`100% · ${fmt(toUnits(spendable,selected.decimals),5)} ${selected.symbol}`;

  }
 }else{
  balanceButton.textContent=wallet.account?"Switch to Polygon Amoy":"Connect wallet";
  balanceButton.dataset.max="";balanceButton.dataset.balanceError="";maxButton.disabled=true;slider.disabled=true;document.querySelectorAll("[data-percent]").forEach(button=>button.disabled=true);
  $("slider-max-label").textContent="Connect on Polygon Amoy to view your balance";
  $("allowance-row").classList.add("hidden");renderPaymentBalanceList();
 }
 await updateEstimate(false);
 await updateAllowanceUI();
}
function syncSlider(){if(!selected||!wallet.account||wallet.chainId!==CONFIG.chainId)return;try{const max=maxSpendableRaw(selected);const amount=fromUnits($("pay-amount").value||"0",selected.decimals);$("amount-slider").value=String(max>0n?Number(amount*1000n/max>1000n?1000n:amount*1000n/max):0)}catch{$("amount-slider").value="0"}}
async function updateEstimate(updateReverse=true){if(!selected){$("estimated-output").textContent=`— ${saleSymbol}`;$("buy-button").disabled=true;return}const amount=$("pay-amount").value;if(!amount||Number(amount)<=0){if(updateReverse)$("receive-amount").value="";$("estimated-output").textContent=`— ${saleSymbol}`;$("buy-button").disabled=true;$("buy-button").textContent="Enter an amount";return}try{const q=await quote(amount,selected);if(updateReverse)$("receive-amount").value=q.output;$("estimated-output").textContent=`${fmt(q.output)} ${saleSymbol}`;const supported=wallet.account&&wallet.chainId===CONFIG.chainId,entry=balanceEntry(selected),balanceReady=!!entry&&entry.raw!==null,withinBalance=balanceReady&&BigInt(q.paymentRaw)<=maxSpendableRaw(selected),enoughInventory=BigInt(q.outputRaw)>0n&&BigInt(q.outputRaw)<=saleInventoryRaw;$("buy-button").disabled=!supported||!balanceReady||!withinBalance||!enoughInventory||salePaused;$("buy-button").textContent=!supported?"Switch network to buy":salePaused?"Sale is paused":!balanceReady?"Balance unavailable":!withinBalance?"Insufficient balance":!enoughInventory?"Insufficient sale inventory":`Buy ${saleSymbol}`;syncSlider()}catch(e){$("estimated-output").textContent=e.message;$("buy-button").disabled=true;$("buy-button").textContent="Rate unavailable"}}
async function updateAllowanceUI(){
 const row=$("allowance-row"),button=$("approve-button"),amount=$("pay-amount").value,token=selected,account=wallet.account;
 if(!token||!account||wallet.chainId!==CONFIG.chainId||token.address.toLowerCase()===CONFIG.native.toLowerCase()||!amount){row.classList.add("hidden");return}
 try{
  const [approved,estimate]=await Promise.all([allowance(token),quote(amount,token)]);
  if(selected?.address.toLowerCase()!==token.address.toLowerCase()||wallet.account?.toLowerCase()!==account.toLowerCase()||$("pay-amount").value!==amount)return;
  const needed=approved===null||BigInt(approved)<BigInt(estimate.paymentRaw);
  row.classList.toggle("hidden",!needed);button.disabled=false;
  if(needed){$("buy-button").disabled=true;$("buy-button").textContent="Approve payment token first"}
 }catch(error){if(selected?.address.toLowerCase()!==token.address.toLowerCase()||wallet.account?.toLowerCase()!==account.toLowerCase()||$("pay-amount").value!==amount)return;row.classList.remove("hidden");button.disabled=false;$("buy-button").disabled=true;$("buy-button").textContent="Check token approval";console.warn("Token approval status is unavailable.",error)}
}
async function paymentInputChanged(){if(!selected)return;await updateEstimate(true);syncSlider();await updateAllowanceUI()}
async function receiveInputChanged(){if(!selected)return;const value=$("receive-amount").value;if(!value||Number(value)<=0){$("pay-amount").value="";$("amount-slider").value="0";await updateEstimate(false);await updateAllowanceUI();return}try{$("pay-amount").value=paymentForSaleAmount(value,selected);await updateEstimate(false);syncSlider();await updateAllowanceUI()}catch(e){$("estimated-output").textContent=e.message;$("buy-button").disabled=true}}
async function connect(){try{await ensureWeb3Library();bindWalletEvents(walletChanged);await connectWallet();clearNotice();await onWalletReady();toast("Wallet connected.")}catch(e){toast(e.message||"Wallet connection failed.",true)}}
async function onWalletReady(){
 networkUI();if(!readReady)return;
 if(wallet.chainId!==CONFIG.chainId){showNotice(`Your wallet is connected to ${chainLabel(wallet.chainId)}. Switch to Polygon Amoy to purchase tokens or manage the sale.`);$("wallet-prompt").classList.remove("hidden");$("purchase-form").classList.add("hidden");await checkOwnerRace();renderPaymentBalanceList();return}
 clearNotice();$("wallet-prompt").classList.add("hidden");$("purchase-form").classList.remove("hidden");renderUserActivity();
 await checkOwnerRace();if(selected)await updatePaymentState(true);else{await refreshAllPaymentBalances();renderPaymentBalanceList()}await refreshSaleWalletBalance();if(wallet.isOwner)await refreshAdmin();
}
async function walletChanged(){
 walletEventVersion++;ownerCheckSeq++;balanceRefreshSeq++;balances.clear();networkUI();
 if(!wallet.account){resetWallet();setOwnerNav();$("wallet-prompt").classList.remove("hidden");$("purchase-form").classList.add("hidden");$("payment-balance").textContent="Connect wallet";$("sale-wallet-balance").textContent="Connect wallet";renderPaymentBalanceList();renderUserActivity();clearNotice();return}
 if(!readReady){networkUI();return}
 await onWalletReady();
}
async function switchChain(){try{await switchToSaleNetwork();await onWalletReady();toast("Connected to Polygon Amoy.")}catch(e){toast(e.message||"Unable to switch network.",true)}}
async function changeAccount(){try{await ensureWeb3Library();await changeWallet();await onWalletReady();toast("Wallet account changed.")}catch(e){toast(e.message||"Unable to change wallet.",true)}}
async function ensureWeb3Library(){
 if(window.Web3)return true;
 if(!web3LoadPromise){
  web3LoadPromise=(async()=>{
   const sources=["https://cdn.jsdelivr.net/npm/web3@1.10.4/dist/web3.min.js","https://unpkg.com/web3@1.10.4/dist/web3.min.js"];
   for(const src of sources){
    try{await new Promise((resolve,reject)=>{const script=document.createElement("script");script.src=src;script.async=true;script.onload=resolve;script.onerror=()=>reject(new Error("Web3 library source unavailable"));document.head.append(script)});if(window.Web3)return true}
    catch(error){console.warn("Trying the alternate wallet library source.",error.message)}
   }
   throw new Error("The wallet connection service could not be loaded. Check your internet connection and reload the page.");
  })().catch(error=>{web3LoadPromise=null;throw error});
 }
 return web3LoadPromise;
}
async function ensureChartLibrary(){
 if(window.Chart)return true;
 if(!chartLoadPromise){
  chartLoadPromise=new Promise((resolve,reject)=>{
   const script=document.createElement("script");script.src="https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.min.js";script.async=true;
   script.onload=()=>resolve(true);script.onerror=()=>reject(new Error("The chart could not be loaded."));document.head.append(script);
  }).catch(error=>{chartLoadPromise=null;throw error});
 }
 return chartLoadPromise;
}
async function refreshAnalytics(){
 try{
  analytics=await loadAnalytics();
  $("total-purchases").textContent=analytics.purchaseCount.toLocaleString();
  $("total-distributed").textContent=`${fmt(toUnits(analytics.sold,saleDecimals),3)} ${saleSymbol}`;
  $("unique-buyers").textContent=analytics.buyers.length?new Set(analytics.parsed.map(x=>x.buyer)).size.toLocaleString():"0";
  try{await ensureChartLibrary();renderSalesChart(analytics.daily,saleDecimals,saleSymbol)}catch(error){console.warn("The sales chart is unavailable; summary data is still shown.",error)}
  $("payment-usage").textContent="Payment method breakdown is not currently available.";
  const top=$("top-buyers");top.replaceChildren();
  analytics.buyers.forEach(([address,value],index)=>{const row=document.createElement("div"),label=document.createElement("span"),amount=document.createElement("b");row.className="table-row";label.textContent=`${index+1}. ${short(address)}`;amount.textContent=`${fmt(toUnits(value,saleDecimals),3)} ${saleSymbol}`;row.append(label,amount);top.append(row)});
  if(!analytics.buyers.length)top.textContent="No purchases indexed yet.";
  renderActivity("public-activity",analytics.parsed.slice(-15).reverse().map(x=>({tx:x.tx,title:x.kind==="reward"?"Purchase reward received":"Token purchased",detail:`${short(x.buyer)} · ${fmt(toUnits(x.amount,saleDecimals),3)} ${saleSymbol}`})),"No confirmed purchases found.");
 }catch(e){console.warn("Analytics are temporarily unavailable.",e);$("public-activity").textContent="Sale analytics are temporarily unavailable. Please try again."}
}
async function refreshAdmin(){
 if(!wallet.isOwner||wallet.chainId!==CONFIG.chainId)return;
 if(!await verifyOwner()){setOwnerNav();return}
 try{await populateAdmin(tokens,knownAssets)}catch(error){$("admin-paused").textContent="Some owner settings are unavailable";console.warn("Admin settings could not be fully loaded.",error)}
 try{
  const latest=Number(await readWeb3.eth.getBlockNumber()),from=Math.max(0,latest-1500),logs=[];
  for(let cursor=from;cursor<=latest;cursor+=500){const end=Math.min(latest,cursor+499);logs.push(...await readWeb3.eth.getPastLogs({fromBlock:cursor,toBlock:end,address:CONFIG.contract}))}
  renderActivity("admin-events",logs.slice(-20).reverse().map(x=>({tx:x.transactionHash,title:"Contract activity",detail:`Block ${x.blockNumber}`})),"No recent sale activity found.");
 }catch(e){$("admin-events").textContent="Recent sale activity is temporarily unavailable.";console.warn("Admin activity could not be loaded.",e)}
}
async function buy(){try{if(!wallet.account||wallet.chainId!==CONFIG.chainId)throw new Error("Connect your wallet to Polygon Amoy first.");const token=selected,account=wallet.account;if(!token)throw new Error("Choose a payment method first.");const amount=$("pay-amount").value,q=await quote(amount,token);if(salePaused)throw new Error("The sale is currently paused.");if(BigInt(q.outputRaw)>saleInventoryRaw)throw new Error("The sale does not have enough tokens available for this purchase.");if(BigInt(q.paymentRaw)>maxSpendableRaw(token))throw new Error("Insufficient balance after reserving native POL for gas.");if(!confirm(`Purchase estimate: ${q.output} ${saleSymbol}\nPayment: ${amount} ${token.symbol}\nContinue to wallet?`))return;$("buy-button").disabled=true;$("buy-button").textContent="Confirm in wallet…";const receipt=await purchase(amount,token);toast("Purchase confirmed on-chain.");$("pay-amount").value="";$("receive-amount").value="";$("amount-slider").value=0;balances.clear();await refreshSale();await refreshSaleWalletBalance();await refreshPaymentTokens();await updatePaymentState(true);if(analytics||document.querySelector(".nav-link.active")?.dataset.view==="overview")refreshAnalytics().catch(error=>console.warn("Analytics refresh failed after purchase.",error));recordUserActivity({tx:receipt.transactionHash,title:"Purchase confirmed",detail:`${amount} ${token.symbol}`},account);}catch(e){toast(e.message||"Purchase failed.",true)}finally{await updateEstimate(false);await updateAllowanceUI()}}
async function approveCurrent(){try{const token=selected,account=wallet.account,amount=$("pay-amount").value;if(!token)throw new Error("Choose a payment method first.");if(!amount)throw new Error("Enter the amount you want to spend first.");$("approve-button").disabled=true;const receipt=await approvePayment(token,amount);toast("Token approval confirmed.");recordUserActivity({tx:receipt.transactionHash,title:"Payment token approved",detail:`${amount} ${token.symbol} approved for the sale`},account);balances.clear();await refreshPaymentTokens();await updatePaymentState(true)}catch(e){toast(e.message||"Approval failed.",true)}finally{$("approve-button").disabled=false}}
function bindUI(){document.querySelectorAll(".nav-link").forEach(b=>b.addEventListener("click",()=>{showView(b.dataset.view);if(b.dataset.view==="overview")refreshAnalytics()}));$("wallet-button").addEventListener("click",()=>wallet.account?changeAccount():connect());$("connect-inline").addEventListener("click",connect);$("switch-chain").addEventListener("click",switchChain);$("change-wallet").addEventListener("click",changeAccount);$("payment-token").addEventListener("change",async()=>{selected=selectedToken();$("pay-amount").value="";$("receive-amount").value="";$("amount-slider").value=0;await updatePaymentState(true)});$("pay-amount").addEventListener("input",paymentInputChanged);$("receive-amount").addEventListener("input",receiveInputChanged);$("amount-slider").addEventListener("input",async()=>{if(!selected||!balanceEntry(selected)||balanceEntry(selected).raw===null)return;const max=maxSpendableRaw(selected);const raw=max*BigInt($("amount-slider").value)/1000n;$("pay-amount").value=raw?toUnits(raw,selected.decimals):"";await paymentInputChanged()});$("payment-balance").addEventListener("click",async()=>{if($("payment-balance").dataset.balanceError){await updatePaymentState(true);return}if(!selected||!balanceEntry(selected)||balanceEntry(selected).raw===null)return;$("pay-amount").value=toUnits(maxSpendableRaw(selected),selected.decimals);paymentInputChanged()});$("max-button").addEventListener("click",()=>{if(!selected||!balanceEntry(selected)||balanceEntry(selected).raw===null)return;$("pay-amount").value=toUnits(maxSpendableRaw(selected),selected.decimals);paymentInputChanged()});document.querySelectorAll("[data-percent]").forEach(b=>b.addEventListener("click",()=>{if(!selected||!balanceEntry(selected)||balanceEntry(selected).raw===null)return;const max=maxSpendableRaw(selected);const raw=max*BigInt(b.dataset.percent)/100n;$("pay-amount").value=raw?toUnits(raw,selected.decimals):"";$("amount-slider").value=String(Number(b.dataset.percent)*10);paymentInputChanged()}));$("buy-button").addEventListener("click",buy);$("approve-button").addEventListener("click",approveCurrent);$("add-sale-token").addEventListener("click",()=>addSaleTokenToWallet().catch(e=>toast(e.message,true)));$("send-tokens").addEventListener("click",sendSaleTokens);$("refresh-analytics").addEventListener("click",refreshAnalytics);$("refresh-activity").addEventListener("click",async()=>{renderUserActivity();if(wallet.account)await updatePaymentState(true)});$("refresh-admin-events").addEventListener("click",refreshAdmin);bindAdmin(refreshAdmin,()=>tokens,()=>knownAssets)}
async function boot(){
 bindUI();
 window.addEventListener("grand-sale-toast",event=>{const detail=event.detail||{};toast(detail.message||"",!!detail.error)});
 window.addEventListener("grand-sale-owner-invalidated",()=>setOwnerNav());
 window.addEventListener("grand-sale-refresh",async()=>{
  if(!readReady)return;
  if(refreshing){refreshQueued=true;return}
  refreshing=true;
  try{await Promise.all([refreshSale(),refreshPaymentTokens(true)]);if(wallet.account&&wallet.chainId===CONFIG.chainId){await updatePaymentState(true);if(wallet.isOwner){await refreshAdmin();lastAdminRefresh=Date.now()}}}
  catch(error){console.warn("Post-transaction refresh failed.",error)}finally{refreshing=false;if(refreshQueued){refreshQueued=false;window.dispatchEvent(new Event("grand-sale-refresh"))}}
 });
 $("contract-link").href=`${CONFIG.explorer}/address/${CONFIG.contract}`;
 $("contract-link").textContent="View contract on Polygonscan ↗";
 networkUI();
 try{await ensureWeb3Library()}catch(error){showNotice(error.message);const retry=document.createElement("button");retry.type="button";retry.className="button button-outline button-small";retry.textContent="Retry";retry.addEventListener("click",()=>location.reload());$("notice").append(" ",retry);return}
 // Attach wallet listeners immediately so account/network changes are never missed
 // while the public RPC and contract metadata are initializing.
 bindWalletEvents(walletChanged);
 let walletBootstrap=Promise.resolve();
 if(window.ethereum){
  walletBootstrap=(async()=>{
   const version=walletEventVersion;
   try{
    const [accounts,chain]=await Promise.all([window.ethereum.request({method:"eth_accounts"}),window.ethereum.request({method:"eth_chainId"})]);
    if(version!==walletEventVersion)return;
    wallet.chainId=Number(chain);
    if(accounts?.length){wallet.account=accounts[0];wallet.web3=new Web3(window.ethereum)}
    networkUI();
   }catch(error){console.warn("Wallet state could not be restored automatically.",error)}
  })();
 }
 try{
  await Promise.all([initRead(),walletBootstrap]);
  readReady=true;
  await Promise.all([refreshSale(),refreshPaymentTokens()]);
  if(wallet.account)await onWalletReady();else{networkUI();renderPaymentBalanceList()}
  // Analytics is deliberately non-blocking: it can scan years of events and must
  // never hold the purchase interface behind a full-history query.
  setTimeout(async()=>{try{await refreshPaymentTokens(false,true);if(wallet.account&&wallet.chainId===CONFIG.chainId)await updatePaymentState(true)}catch(error){console.warn("Additional payment methods could not be discovered yet.",error)}},350);
 }catch(error){
  console.error("GrandSale initialization failed.",error);
  showNotice(`GrandSale could not finish connecting to Polygon Amoy: ${error.message}`);
  $("sale-status").textContent="Connection unavailable";
  $("inventory").textContent="Temporarily unavailable";
  $("sale-state").textContent="Unavailable";
  const retry=document.createElement("button");retry.type="button";retry.className="button button-outline button-small";retry.textContent="Retry";retry.addEventListener("click",()=>location.reload());$("notice").append(" ",retry);
 }
 let lastPoll=0;
 refreshTimer=setInterval(async()=>{
  if(document.hidden||refreshing||!readReady)return;
  refreshing=true;
  try{
   await refreshSale();
   if(Date.now()-lastPoll>90000){await refreshPaymentTokens(false,true);lastPoll=Date.now()}
   if(wallet.account&&wallet.chainId===CONFIG.chainId){await updatePaymentState(true);await refreshSaleWalletBalance();if(wallet.isOwner&&Date.now()-lastAdminRefresh>90000){await refreshAdmin();lastAdminRefresh=Date.now()}}
  }catch(error){console.warn("Background refresh failed.",error)}
  finally{refreshing=false;if(refreshQueued){refreshQueued=false;window.dispatchEvent(new Event("grand-sale-refresh"))}}
 },CONFIG.pollMs);
 document.addEventListener("visibilitychange",()=>{if(!document.hidden&&readReady){refreshSale().catch(e=>console.warn(e));if(wallet.account&&wallet.chainId===CONFIG.chainId){updatePaymentState(true).catch(e=>console.warn(e));refreshSaleWalletBalance().catch(e=>console.warn(e))}if(analytics&&document.querySelector(".nav-link.active")?.dataset.view==="overview")refreshAnalytics().catch(e=>console.warn(e))}});
}
boot();
