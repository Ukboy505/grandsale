import {CONFIG} from "./config.js";
import {readWeb3,contract,saleToken,saleDecimals,saleSymbol,inventory,deploymentBlock,tokenContract,toUnits} from "./contract.js";
const topic=readWeb3?.utils?.sha3("TokenPurchased(address,uint256,uint256)");
export async function loadAnalytics(){
 const start=await deploymentBlock(), latest=Number(await readWeb3.eth.getBlockNumber());
 const logs=[];const purchaseTopic=readWeb3.utils.sha3("TokenPurchased(address,uint256,uint256)");
 for(let from=start;from<=latest;from+=CONFIG.analyticsChunk){
   const to=Math.min(latest,from+CONFIG.analyticsChunk-1);
   const part=await readWeb3.eth.getPastLogs({fromBlock:from,toBlock:to,address:CONFIG.contract,topics:[purchaseTopic]});
   logs.push(...part);
 }
 const buyers=new Map(), daily=new Map(), payments=new Map();let sold=0n;
 const parsed=[];
 for(const log of logs){
  try{
   const e=readWeb3.eth.abi.decodeLog([{indexed:true,name:"buyer",type:"address"},{indexed:false,name:"tokenAmount",type:"uint256"},{indexed:false,name:"paymentAmount",type:"uint256"}],log.data,log.topics.slice(1));
   const amount=BigInt(e.tokenAmount);sold+=amount;const buyer=e.buyer.toLowerCase();buyers.set(buyer,(buyers.get(buyer)||0n)+amount);
   const block=await readWeb3.eth.getBlock(log.blockNumber);const day=new Date(Number(block.timestamp)*1000).toISOString().slice(0,10);daily.set(day,(daily.get(day)||0n)+amount);
   parsed.push({buyer,amount:amount.toString(),paymentAmount:e.paymentAmount,blockNumber:log.blockNumber,tx:log.transactionHash,day});
  }catch(err){console.warn("Could not decode purchase event",err)}
 }
 const current=await inventory();
 const events=await readWeb3.eth.getPastLogs({fromBlock:Math.max(start,latest-3000),toBlock:"latest",address:CONFIG.contract});
 const uniqueEvents=new Map();
 for(const l of events.slice(-40).reverse())uniqueEvents.set(l.transactionHash,{tx:l.transactionHash,block:l.blockNumber,topics:l.topics});
 return {purchaseCount:logs.length,sold:sold.toString(),buyers:[...buyers].sort((a,b)=>a[1]>b[1]?-1:1).slice(0,10),daily:[...daily].sort((a,b)=>a[0].localeCompare(b[0])),inventory:current,events:[...uniqueEvents.values()].slice(0,15),parsed};
}