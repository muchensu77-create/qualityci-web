async function main({ params }) {
var QCI=(()=>{var s=Object.defineProperty;var S=Object.getOwnPropertyDescriptor;var R=Object.getOwnPropertyNames;var O=Object.prototype.hasOwnProperty;var f=(e,o)=>{for(var t in o)s(e,t,{get:o[t],enumerable:!0})},x=(e,o,t,n)=>{if(o&&typeof o=="object"||typeof o=="function")for(let r of R(o))!O.call(e,r)&&r!==t&&s(e,r,{get:()=>o[r],enumerable:!(n=S(o,r))||n.enumerable});return e};var L=e=>x(s({},"__esModule",{value:!0}),e);var A={};f(A,{run:()=>p});function E(e,o=null){try{return(typeof e=="string"?JSON.parse(e):e)??o}catch{return o}}var _=/^\/#share-s[0-9a-f]{40}$/,C=/^(?:M001|M018|K001)$/;function u(e,o,t){let{path:n}=E(t,{});return _.test(n)?`[打开完整网页${o.stage==="after"?"，下载改好的文件":"看这次核对"}](${e}${n})`:`[打开完整网页](${e}/${C.test(o.caseId)?`#demo-${o.caseId}`:""})`}function p({reply:e,has_result:o,has_approval:t,result_saved:n,approval_saved:r,site:c="",page:a="",shared:l=""}){if(o&&n!==!0||t&&r!==!0)return{reply:`${e}

这次没存上，请再说一遍。`};let i=c?E(a):null;return{reply:i?`${e}

${u(c,i,l)}`:e}}return L(A);})();
return QCI.run(params);
}
