import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import '@fontsource-variable/golos-text'
import {createIcons, BusFront, Clock, Search, LocateFixed, X} from 'lucide'
import './style.css'

const icons=()=>createIcons({icons:{BusFront,Clock,Search,LocateFixed,X}})
const $=s=>document.querySelector(s)
const origin=L.latLng(55.0302,82.9204)
const map=L.map('map',{zoomControl:false,zoomSnap:.25,zoomAnimation:false}).setView(origin,15)
L.control.zoom({position:'topright',zoomInTitle:'Приблизить',zoomOutTitle:'Отдалить'}).addTo(map)
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,
  attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'})
  .on('loading',()=> $('output').hidden=true)
  .on('tileerror',()=> $('output').hidden=false).addTo(map)
L.control.scale({imperial:false,position:'bottomright'}).addTo(map)
const layer=L.layerGroup().addTo(map)
const fleet=[
 [142,55.0325,82.9186,480,'А 142 МК',80],[87,55.0273,82.922,12,'Т 087 ВЕ',95],
 [215,55.031,82.929,40,'С 215 ХР',80],[306,55.0289,82.9102,62,'М 306 ОН',72],
 [54,55.037,82.9155,25,'В 054 ТА',95],[118,55.023,82.925,130,'К 118 МЕ',80],
 [327,55.041,82.932,32,'О 327 АВ',72]
]
let center=origin, selected=142
const rows=$('#rows'), detail=$('article'), search=$('input')
const bus='<i data-lucide="bus-front"></i>', clock='<i data-lucide="clock"></i>'
function render(fit=false,focus=false){
 const radius=Number($('select').value)
 layer.clearLayers()
 const area=L.circle(center,{radius,color:'#336bd0',weight:1.5,dashArray:'6 6',fillOpacity:.05,interactive:false}).addTo(layer)
 L.circleMarker(center,{radius:7,weight:3,color:'white',fillOpacity:1,fillColor:'#165bcc',interactive:false}).addTo(layer)
 if(fit) map.fitBounds(area.getBounds(),{padding:[54,66],animate:false})
 const items=fleet.map(([id,lat,lng,age,plate,capacity])=>({id,pos:[lat,lng],age,plate,capacity,d:center.distanceTo([lat,lng])}))
   .filter(v=>v.d<=radius && String(v.id).includes(search.value.trim())).sort((a,b)=>a.d-b.d)
 $('#count').textContent=items.length
 rows.innerHTML=items.length?'':'<p>Машин нет. Измените радиус или поиск.</p>'
 if(!items.some(v=>v.id===selected)) selected=null
 detail.hidden=selected===null
 for(const {id,pos,age,plate,capacity,d} of items){
  const active=id===selected, old=age>=300
  const time=age<60?age+' сек':Math.floor(age/60)+' мин'
  const ageLabel=(old?clock:'')+time
  const row=document.createElement('button')
  row.className='cols row'
  row.dataset.id=id
  row.setAttribute('aria-pressed',active)
  row.innerHTML=`<b>${bus}${id}</b><span>${Math.round(d)} м</span><span class="${old?'old':''}">${ageLabel} назад</span>`
  rows.append(row)
  const marker=L.marker(pos,{keyboard:false,bubblingMouseEvents:false,zIndexOffset:active?1000:0,icon:L.divIcon({
   className:'pin',iconSize:[0,0],html:`<div class="${active?'chosen':''}">${bus}${id}${old?'<span>'+ageLabel+'</span>':''}</div>`
  })}).addTo(layer)
  row.onclick=()=>{selected=id; map.panInside(pos,{padding:[88,98],animate:false});render(false,true)}
  marker.on('click',row.onclick)
  row.onmouseenter=row.onfocus=()=>marker.getElement().classList.add('hover')
  row.onmouseleave=row.onblur=()=>marker.getElement().classList.remove('hover')
  if(active){
   const at=new Date(Date.UTC(2026,11,5,10,24)-age*1000).toISOString().slice(11,19)
   detail.innerHTML=`<button aria-label="Закрыть карточку"><i data-lucide="x"></i></button>
   <div>Автобус · ID ${id}</div><h2>${plate} <small>154</small></h2>
   <div class="stamp ${old?'old':''}">${clock} Координата в ${at} · ${time} назад</div>
   <div class="spec"><div>Вместимость<b>${capacity} пассажиров</b></div><div>Допуск до<b>31 декабря 2026</b></div></div>`
   detail.querySelector('button').onclick=closeCard
  }
 }
 icons()
 if(focus) rows.querySelector('[aria-pressed=true]')?.focus()
}
function closeCard(){
 const id=selected
 selected=null
 render()
 rows.querySelector('[data-id="'+id+'"]')?.focus()
}
rows.onkeydown=e=>{
 const next={ArrowDown:'nextElementSibling',ArrowUp:'previousElementSibling'}[e.key]
 if(next){e.preventDefault();e.target[next]?.focus()}
}
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&selected&&e.target!==search)closeCard()})
search.oninput=()=>render()
$('select').onchange=()=>render(true)
function move(point){
 center=point
 $('#home span').textContent=point===origin?'Площадь Ленина':'Вернуть центр'
 $('#here').hidden=true
 render(true)
}
$('#home').onclick=()=>move(origin)
$('#here').onclick=()=>move(map.getCenter())
map.on('click',e=>move(e.latlng)).on('dragend',()=>$('#here').hidden=false)
render(true)
