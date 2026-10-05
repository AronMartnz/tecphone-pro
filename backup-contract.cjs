const {validateWrite}=require('./validation.cjs');
const schemas={
clients:['id','name','phone','email','address','notes','created_at'],
jobs:['id','title','client_id','type','status','priority','description','amount','due_date','created_at'],
projects:['id','name','client_id','status','progress','budget','notes','created_at'],
inventory:['id','name','sku','quantity','min_quantity','unit_cost','created_at'],
payments:['id','job_id','client_id','description','amount','method','status','paid_at','provider','provider_preference_id','provider_payment_id','checkout_url','external_reference','created_at']
};
const order=Object.keys(schemas),maxBytes=850000,maxRows=2500;
function valid(snapshot){
  if(!snapshot||snapshot.version!==1||!snapshot.tables||Object.keys(snapshot.tables).some(table=>!schemas[table]))return false;
  if(new TextEncoder().encode(JSON.stringify(snapshot)).byteLength>maxBytes)return false;
  let total=0;const ids={};
  for(const table of order){
    const rows=snapshot.tables[table];if(!Array.isArray(rows)||(total+=rows.length)>maxRows)return false;
    ids[table]=new Set();
    for(const row of rows){
      if(!row||Array.isArray(row)||typeof row!=='object'||schemas[table].some(key=>!Object.hasOwn(row,key))||Object.keys(row).some(key=>!schemas[table].includes(key))||!Number.isSafeInteger(row.id)||row.id<1||ids[table].has(row.id))return false;
      ids[table].add(row.id);const input={};
      for(const [key,value]of Object.entries(row)){
        if(['id','created_at','provider','provider_preference_id','provider_payment_id','checkout_url','external_reference'].includes(key)){if(key!=='id'&&(typeof value!=='string'||value.length>4000))return false;}
        else input[key]=value;
      }
      // Provider-owned historical enums are preserved, but types/ranges/dates still validate.
      if(validateWrite(table,input,{...row,provider:''}).error)return false;
    }
  }
  for(const table of order)for(const row of snapshot.tables[table])for(const [field,target]of [['client_id','clients'],['job_id','jobs']])if(Object.hasOwn(row,field)&&row[field]!==null&&!ids[target].has(row[field]))return false;
  return true;
}
const snapshotSql="SELECT json_object('version',1,'tables',json_object("+order.map(table=>`'${table}',json((SELECT json_group_array(json_object(${schemas[table].map(field=>`'${field}',${field}`).join(',')})) FROM (SELECT * FROM ${table} ORDER BY id)))`).join(',')+')) AS snapshot';
module.exports={schemas,order,maxBytes,maxRows,valid,snapshotSql};
