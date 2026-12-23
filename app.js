/* Hangari — storefront + staff dashboard */
(() => {
  const cfg = window.HANGARI_CONFIG || {};
  const configured = cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY &&
    !cfg.SUPABASE_URL.includes("TU-PROYECTO") && !cfg.SUPABASE_ANON_KEY.includes("TU_SUPABASE");
  const db = configured && window.supabase ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY) : null;

  const $ = (s) => document.querySelector(s);
  const money = (n) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(Number(n || 0));
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
  // ===== IMÁGENES DEL MENÚ =====
  // Las fotos viven en la carpeta img/productos/. En Supabase (columna image_url) y en los productos demo
  // solo se escribe la ruta dentro de esa carpeta, ej.: "proteinas/pernil-de-cerdo-horneado.jpg".
  // Una URL completa (https://...) también funciona. Si la foto no existe se ve el placeholder.
  const PRODUCT_IMG_BASE = "img/productos/";
  const PRODUCT_IMG_PLACEHOLDER = PRODUCT_IMG_BASE + "_placeholder.svg";

  let products = [], cart = [], currentUser = null, profile = null, orders = [], orderFilter = "Todos", orderRouteFilter = "Todas", orderDateFilter = "all";
  let statsPeriod = "all", inventoryItems = [], inventoryMovements = [], selectedInventoryCategory = "Proteínas", staffRealtimeChannel = null;
  let sellers = [], sellerChartMetric = "orders", sellerStatsPeriod = "all", sellerAnalysisOpen = false;
  const isWeightProduct=p=>p.name!=="Pollo relleno"&&["Proteínas","Ensaladas"].includes(p.category);
  const kg=n=>Number(n).toLocaleString("es-CO",{maximumFractionDigits:2});
  const unitPrice=p=>Number(p.price)/(isWeightProduct(p)?Number(p.base_weight_kg||1):1);
  let toastTimer;

  function notify(message, error=false) {
    const t=$("#toast"); t.textContent=message; t.classList.remove("hidden"); t.classList.toggle("error",error);
    clearTimeout(toastTimer); toastTimer=setTimeout(()=>t.classList.add("hidden"),3800);
  }
  function openModal(id){ $("#"+id).classList.remove("hidden"); }
  function closeModal(id){ $("#"+id).classList.add("hidden"); }
  function lineTotal(x){return Math.round(x.price*x.quantity)+(x.weighted && x.quantity%1===0.5?5000:0);}
  function total(){ return cart.reduce((s,x)=>s+lineTotal(x),0); }
  function productImage(p){
    const src = String(p.image_url || p.image || "").trim();
    if (!src) return PRODUCT_IMG_PLACEHOLDER;
    if (/^(https?:)?\/\//i.test(src) || src.startsWith("data:")) return src.replace(/'/g, "%27");
    return encodeURI(PRODUCT_IMG_BASE + src.replace(/^[.\/\\]+/, "")).replace(/'/g, "%27");
  }

  async function loadProducts() {
    if (db) {
      const {data,error}=await db.from("products").select("id,name,description,category,price,unit,image_url,image_gallery,base_weight_kg,active").eq("active",true).order("sort_order");
      if (!error && data) products=data;
      else { console.error(error); products=[]; notify("No fue posible cargar el catálogo. Revisa la conexión e inténtalo de nuevo.",true); }
    } else {products=[]; notify("El catálogo no está disponible en este momento.",true);}
    renderProducts();
  }
  async function generateCatalogPdf(mode) {
    const downloadButton = $("#download-catalog-pdf");
    const shareButton = $("#share-catalog-pdf");
    const status = $("#catalog-pdf-status");
    if (!downloadButton || !status) return;
    if (!db) { notify("El catálogo no está disponible. Revisa la conexión e inténtalo de nuevo.", true); return; }
    if (!window.HangariCatalogPdf) { notify("No fue posible iniciar el generador PDF.", true); return; }
    const originalDownload = downloadButton.innerHTML;
    const originalShare = shareButton ? shareButton.innerHTML : "";
    downloadButton.disabled = true;
    if (shareButton) shareButton.disabled = true;
    downloadButton.textContent = "Preparando PDF...";
    status.textContent = "Consultando el catálogo vigente...";
    try {
      const {data, error} = await db.from("products")
        .select("name,category,price,description,unit,image_url,base_weight_kg,sort_order")
        .eq("active", true).order("sort_order", {ascending:true}).order("name", {ascending:true});
      if (error) throw error;
      if (!data || !data.length) throw new Error("No hay productos activos en el catálogo.");
      const file = await window.HangariCatalogPdf.create(data, function (message) {
        status.textContent = message;
      });
      if (mode === "share" && typeof navigator.share === "function" && typeof File === "function") {
        const attachment = new File([file.blob], file.filename, {type:"application/pdf"});
        if (!navigator.canShare || navigator.canShare({files:[attachment]})) {
          await navigator.share({
            title: "Catálogo navideño Hangari",
            text: "Conoce nuestras preparaciones y precios.",
            files: [attachment]
          });
          status.textContent = "Catálogo listo para compartir.";
          return;
        }
      }
      window.HangariCatalogPdf.download(file);
      status.textContent = file.products + " productos en " + file.pages + " páginas. PDF descargado.";
      if (mode === "share") notify("El PDF se descargó. Puedes adjuntarlo en WhatsApp.");
      else notify("Catálogo PDF descargado correctamente.");
    } catch (error) {
      if (error && error.name === "AbortError") { status.textContent = "Compartir cancelado."; return; }
      console.error("Hangari PDF:", error);
      status.textContent = "No fue posible generar el PDF.";
      notify(error && error.message ? error.message : "Ocurrió un error al crear el PDF.", true);
    } finally {
      downloadButton.disabled = false;
      downloadButton.innerHTML = originalDownload;
      if (shareButton) { shareButton.disabled = false; shareButton.innerHTML = originalShare; }
    }
  }


  async function loadSellers() {
    if (!db) return;
    const {data,error}=await db.from("sellers")
      .select("id,name,active,is_system,created_at").order("name",{ascending:true});
    if (error) {
      console.error("No fue posible cargar vendedores:",error);
      if (profile?.role==="admin") notify("No fue posible cargar la lista de vendedores.",true);
      return;
    }
    sellers=data||[];
    const picker=$("#checkout-seller");
    if (picker) {
      const previous=picker.value;
      const active=sellers.filter(x=>x.active);
      const names=["Hangari",...active.filter(x=>x.name.toLowerCase()!=="hangari").map(x=>x.name)];
      picker.innerHTML=names.map(n=>'<option value="'+esc(n)+'">'+esc(n)+'</option>').join("");
      picker.value=names.includes(previous)?previous:"Hangari";
    }
    if (profile?.role==="admin") {
      renderSellerRegistry();
      if (!$("#sellers-view").classList.contains("hidden")) renderSellerAnalytics();
    }
  }
  function renderSellerRegistry() {
    const target=$("#seller-admin-list");
    if (!target) return;
    target.innerHTML=sellers.map(x=>'<div class="seller-admin-item"><div class="seller-admin-person"><span class="seller-admin-avatar">'+esc(x.name.trim().slice(0,1).toUpperCase())+'</span><div><strong>'+esc(x.name)+'</strong><small>'+(x.is_system?'Vendedor predeterminado':x.active?'Disponible para pedidos':'Inactivo · conserva historial')+'</small></div></div>'+(x.is_system?'<span class="seller-default-tag">Predeterminado</span>':'<button class="btn btn-small '+(x.active?'btn-outline':'btn-primary')+'" type="button" data-seller-toggle="'+esc(x.id)+'">'+(x.active?'Desactivar':'Activar')+'</button>')+'</div>').join("");
  }
  async function createSeller(e) {
    e.preventDefault();
    if (profile?.role!=="admin"||!db) return;
    const form=e.currentTarget,button=form.querySelector('button[type="submit"]');
    const name=String(new FormData(form).get("name")||"").trim().replace(/\s+/g," ");
    if(name.length<2){notify("Escribe el nombre del vendedor.",true);return;}
    button.disabled=true;button.textContent="Registrando...";
    try {
      const {error}=await db.from("sellers").insert({name});
      if(error)throw error;
      form.reset();
      await loadSellers();
      notify("Vendedor "+name+" registrado.");
    }catch(error){
      console.error(error);
      notify(error.code==="23505"?"Ese vendedor ya está registrado.":error.message||"No se pudo registrar el vendedor.",true);
    }finally{button.disabled=false;button.textContent="Agregar vendedor";}
  }
  async function toggleSeller(id) {
    if(profile?.role!=="admin"||!db)return;
    const seller=sellers.find(x=>x.id===id);
    if(!seller||seller.is_system)return;
    const {data,error}=await db.from("sellers").update({active:!seller.active}).eq("id",id).select("id");
    if(error||!data?.length){notify(error?.message||"No fue posible actualizar al vendedor.",true);return;}
    await loadSellers();
    notify("El vendedor quedó "+(seller.active?"inactivo.":"activo.")+" Su historial se conserva.");
  }
  function openSellerChange(orderId) {
    if(profile?.role!=="admin")return;
    const order=orders.find(o=>o.id===orderId);if(!order)return;
    const form=$("#seller-change-form"),select=$("#order-seller-select");
    form.elements.order_id.value=orderId;
    select.innerHTML=sellers.filter(x=>x.active).map(x=>'<option value="'+esc(x.name)+'">'+esc(x.name)+'</option>').join("");
    const current=order.seller||"Hangari";
    if(sellers.some(x=>x.active&&x.name===current))select.value=current;
    else if(sellers.some(x=>x.active&&x.name==="Hangari"))select.value="Hangari";
    openModal("seller-change-modal");
  }
  async function changeOrderSeller(e) {
    e.preventDefault();
    if(profile?.role!=="admin")return;
    const form=e.currentTarget,values=Object.fromEntries(new FormData(form)),button=form.querySelector('button[type="submit"]');
    button.disabled=true;button.textContent="Guardando...";
    try{
      const {error}=await db.rpc("admin_set_order_seller",{p_order_id:values.order_id,p_seller:values.seller});
      if(error)throw error;
      closeModal("seller-change-modal");
      notify("Vendedor del pedido actualizado.");
      await loadOrders();
    }catch(error){console.error(error);notify(error.message||"No se pudo corregir el vendedor.",true);}
    finally{button.disabled=false;button.textContent="Guardar vendedor";}
  }

  function galleryImages(p) {
    const primary = String(p.image_url || p.image || "").trim();
    const extras = Array.isArray(p.image_gallery) ? p.image_gallery : [];
    return [...new Set([primary, ...extras].map(x => String(x || "").trim()).filter(Boolean))];
  }
  function resolveProductImage(src) {
    if (!src) return PRODUCT_IMG_PLACEHOLDER;
    if (/^(https?:)?\/\//i.test(src) || src.startsWith("data:")) return src.replace(/'/g, "%27");
    return encodeURI(PRODUCT_IMG_BASE + src.replace(/^[.\/\\]+/, "")).replace(/'/g, "%27");
  }
  function renderProducts(category="Todos") {
    const list=category==="Todos"?products:products.filter(p=>p.category===category);
    $("#product-grid").innerHTML=list.length?list.map(p=>`
      <article class="product-card">
        <button class="product-photo product-photo-button" type="button" data-gallery="${esc(p.id)}" aria-label="Ver fotografías de ${esc(p.name)}" style="background-image:url('${esc(productImage(p))}'),url('${PRODUCT_IMG_PLACEHOLDER}')">
          <span class="product-category">${esc(p.category)}</span>
          <span class="photo-hint">Ver fotografías <span aria-hidden="true">↗</span></span>
        </button>
        <div class="product-info"><div><h3>${esc(p.name)}</h3><p>${esc(p.description||"Preparado para compartir.")}</p></div>
          <div class="product-buy"><div><strong>${money(p.price)}</strong><small>${isWeightProduct(p)?kg(p.base_weight_kg||1)+" kg":esc(p.unit||"")}</small></div>
          <button class="add-button" data-add="${esc(p.id)}" aria-label="Agregar ${esc(p.name)}">+</button></div>
        </div>
      </article>`).join(""):'<p class="empty-state">No hay productos disponibles para mostrar.</p>';
    document.querySelectorAll("[data-add]").forEach(b=>b.addEventListener("click",()=>addToCart(b.dataset.add)));
    document.querySelectorAll("[data-gallery]").forEach(b=>b.addEventListener("click",()=>openProductGallery(b.dataset.gallery)));
  }
  function ensureGalleryModal() {
    if ($("#product-gallery-modal")) return;
    document.body.insertAdjacentHTML("beforeend", `
      <div class="gallery-backdrop hidden" id="product-gallery-modal" role="dialog" aria-modal="true" aria-label="Fotografías del producto">
        <section class="gallery-dialog">
          <button class="gallery-close" type="button" aria-label="Cerrar">×</button>
          <p class="eyebrow">Conoce cada detalle</p>
          <h2 class="gallery-title"></h2>
          <div class="gallery-main-wrap">
            <button class="gallery-arrow gallery-prev" type="button" aria-label="Fotografía anterior">‹</button>
            <img class="gallery-main" alt="">
            <button class="gallery-arrow gallery-next" type="button" aria-label="Fotografía siguiente">›</button>
          </div>
          <div class="gallery-thumbs" aria-label="Seleccionar fotografía"></div>
          <p class="gallery-counter"></p>
        </section>
      </div>`);
    const modal=$("#product-gallery-modal");
    modal.addEventListener("click",e=>{if(e.target===modal||e.target.closest(".gallery-close"))closeProductGallery();});
    modal.querySelector(".gallery-prev").addEventListener("click",()=>changeGalleryImage(-1));
    modal.querySelector(".gallery-next").addEventListener("click",()=>changeGalleryImage(1));
    modal.querySelector(".gallery-thumbs").addEventListener("click",e=>{
      const b=e.target.closest("[data-gallery-index]");
      if(b)showGalleryImage(Number(b.dataset.galleryIndex));
    });
    document.addEventListener("keydown",e=>{
      if(modal.classList.contains("hidden"))return;
      if(e.key==="Escape")closeProductGallery();
      if(e.key==="ArrowLeft")changeGalleryImage(-1);
      if(e.key==="ArrowRight")changeGalleryImage(1);
    });
  }
  let activeGalleryImages=[], activeGalleryIndex=0;
  function openProductGallery(id) {
    const p=products.find(x=>String(x.id)===String(id));
    if(!p)return;
    activeGalleryImages=galleryImages(p);
    if(!activeGalleryImages.length)return;
    activeGalleryIndex=0;
    ensureGalleryModal();
    $("#product-gallery-modal .gallery-title").textContent=p.name;
    showGalleryImage(0);
    $("#product-gallery-modal").classList.remove("hidden");
    document.body.classList.add("gallery-open");
  }
  function showGalleryImage(index) {
    if(!activeGalleryImages.length)return;
    activeGalleryIndex=(index+activeGalleryImages.length)%activeGalleryImages.length;
    const modal=$("#product-gallery-modal");
    const src=resolveProductImage(activeGalleryImages[activeGalleryIndex]);
    const img=modal.querySelector(".gallery-main");
    img.src=src; img.alt=modal.querySelector(".gallery-title").textContent+" — fotografía "+(activeGalleryIndex+1);
    modal.querySelector(".gallery-counter").textContent=(activeGalleryIndex+1)+" de "+activeGalleryImages.length;
    modal.querySelector(".gallery-prev").disabled=activeGalleryImages.length<2;
    modal.querySelector(".gallery-next").disabled=activeGalleryImages.length<2;
    modal.querySelector(".gallery-thumbs").innerHTML=activeGalleryImages.map((path,i)=>`
      <button type="button" class="gallery-thumb ${i===activeGalleryIndex?"active":""}" data-gallery-index="${i}" aria-label="Ver fotografía ${i+1}">
        <img src="${esc(resolveProductImage(path))}" alt="">
        <span>${i===0?"Preparado":"Empaque"}</span>
      </button>`).join("");
  }
  function changeGalleryImage(delta){showGalleryImage(activeGalleryIndex+delta);}
  function closeProductGallery(){
    const modal=$("#product-gallery-modal");
    if(modal)modal.classList.add("hidden");
    document.body.classList.remove("gallery-open");
  }
  const dishRules = {
    "Plato 1": { count: 1, proteins: ["Capón relleno envuelto en tocineta","Medallones de cerdo","Pechuga Cordon Bleu"] },
    "Plato 2": { count: 2, proteins: ["Capón relleno envuelto en tocineta","Medallones de cerdo","Pechuga Cordon Bleu"] },
    "Plato 3": { count: 2, proteins: ["Capón relleno envuelto en tocineta","Medallones de cerdo","Pechuga Cordon Bleu","Lomo relleno","Pollo relleno"] }
  };
  const saladChoices=["Ensalada rusa","Ensalada colombiana"];
  const garnishChoices=["Papa amarilla en cascos","Papa a la francesa","Pan navideño","Rapiyuca"];
  function openDishConfigurator(p) {
    const rule=dishRules[p.name]; if(!rule){notify("No encontramos la configuración de este plato.",true);return;}
    let modal=$("#dish-config-modal");
    if(!modal){
      document.body.insertAdjacentHTML("beforeend",'<div class="modal-backdrop hidden" id="dish-config-modal"><section class="modal dish-config-modal" role="dialog" aria-modal="true" aria-labelledby="dish-config-title"><button class="icon-button modal-close" type="button" data-dish-close aria-label="Cerrar">×</button><p class="eyebrow">Personaliza tu plato</p><h2 id="dish-config-title"></h2><p class="dish-config-intro">Elige cómo quieres disfrutarlo. Todos los acompañamientos están incluidos.</p><form id="dish-config-form" class="form-grid"></form></section></div>');
      modal=$("#dish-config-modal");
      modal.addEventListener("click",e=>{if(e.target===modal||e.target.closest("[data-dish-close]"))modal.classList.add("hidden");});
    }
    $("#dish-config-title").textContent=p.name+" · "+money(p.price);
    let fields="";
    for(let i=0;i<rule.count;i++){
      fields+='<label class="span-2">Proteína '+(i+1)+'<select name="protein_'+i+'" required><option value="">Selecciona una opción</option>';
      fields+=rule.proteins.map(n=>'<option value="'+esc(n)+'">'+esc(n)+'</option>').join("");
      fields+='</select></label>';
    }
    fields+='<label class="span-2">Ensalada<select name="salad" required><option value="">Selecciona una ensalada</option>'+saladChoices.map(n=>'<option value="'+esc(n)+'">'+esc(n)+'</option>').join("")+'</select></label>';
    const garnishImages={
      "Papa amarilla en cascos":"papa-amarilla-cascos.jpg",
      "Papa a la francesa":"papas-francesa.jpg",
      "Pan navideño":"pan-navideño.jpg",
      "Rapiyuca":"rapi-yuca.jpg"
    };
    fields+='<div class="garnish-field span-2"><span class="garnish-field-title">Guarnición</span><div class="garnish-options">'+garnishChoices.map(n=>'<label class="garnish-option"><input type="radio" name="garnish" value="'+esc(n)+'" required><span class="garnish-option-card"><img src="'+encodeURI(PRODUCT_IMG_BASE+'guarnicion/'+garnishImages[n])+'" alt="'+esc(n)+'" loading="lazy"><span>'+esc(n)+'</span></span></label>').join("")+'</div></div>';
    fields+='<div class="checkout-summary span-2"><span>Precio del plato</span><strong>'+money(p.price)+'</strong></div><button class="btn btn-primary btn-full span-2" type="submit">Agregar al pedido</button>';
    $("#dish-config-form").innerHTML=fields;
    $("#dish-config-form").onsubmit=e=>{
      e.preventDefault();const d=Object.fromEntries(new FormData(e.currentTarget).entries());
      const options={proteinas:Array.from({length:rule.count},(_,i)=>d["protein_"+i]),ensalada:d.salad,guarnicion:d.garnish};
      cart.push({key:"dish-"+Date.now()+"-"+Math.random().toString(36).slice(2,8),id:p.id,name:p.name,price:Number(p.price),quantity:1,options});
      modal.classList.add("hidden");renderCart();notify(p.name+" se agregó con sus acompañamientos.");
    };
    modal.classList.remove("hidden");
  }
  function addToCart(id) {
    const p=products.find(x=>String(x.id)===String(id)); if(!p)return;
    if(dishRules[p.name]){openDishConfigurator(p);return;}
    const weighted=isWeightProduct(p),step=weighted?0.5:1;
    const found=cart.find(x=>String(x.id)===String(id)&&!x.options);
    if(found)found.quantity+=step;else cart.push({key:"item-"+Date.now()+"-"+Math.random().toString(36).slice(2,8),id:p.id,name:p.name,price:unitPrice(p),quantity:step,weighted});
    renderCart();notify(p.name+" se agregó a tu pedido.");
  }
  function changeQty(key,delta) {
    const item=cart.find(x=>x.key===key);if(!item)return;
    item.quantity+=delta*(item.weighted?0.5:1);if(item.quantity<=0)cart=cart.filter(x=>x.key!==key);renderCart();
  }
  function optionsSummary(o) {
    if(!o||o.sale_unit==="kg")return "";
    return [].concat(o.proteinas||[],o.ensalada||[],o.guarnicion||[]).filter(Boolean).join(" · ");
  }
  function renderCart() {
    $("#cart-count").textContent=cart.length;
    $("#cart-total").textContent=money(total());$("#checkout-total").textContent=money(total());
    $("#checkout-open").disabled=!cart.length;
    $("#cart-items").innerHTML=cart.length?cart.map(x=>'<article class="cart-item"><div class="cart-item-copy"><strong>'+esc(x.name)+'</strong><small>'+money(x.price)+(x.weighted?' por kg':' c/u')+'</small>'+(x.options?'<small class="cart-options">'+esc(optionsSummary(x.options))+'</small>':'')+'<div class="quantity"><button data-qty="'+esc(x.key)+'" data-delta="-1">−</button><span>'+kg(x.quantity)+(x.weighted?' kg':x.name==='Pollo relleno'?(x.quantity===1?' unidad':' unidades'):'')+'</span><button data-qty="'+esc(x.key)+'" data-delta="1">+</button></div></div><strong>'+money(lineTotal(x))+'</strong></article>').join(""):'<p class="empty-state">Tu carrito está esperando algo delicioso.</p>';
    document.querySelectorAll("[data-qty]").forEach(b=>b.addEventListener("click",()=>changeQty(b.dataset.qty,Number(b.dataset.delta))));
  }
  function showCart(){ $("#cart-overlay").classList.remove("hidden"); $("#cart-drawer").classList.remove("hidden"); }
  function hideCart(){ $("#cart-overlay").classList.add("hidden"); $("#cart-drawer").classList.add("hidden"); }
  function showOrderSuccess(orderCode) {
    $("#order-success-code").textContent = String(orderCode || "Registrado");
    $("#order-success").classList.remove("hidden");
    document.body.classList.add("success-open");
  }
  function closeOrderSuccess() {
    $("#order-success").classList.add("hidden");
    document.body.classList.remove("success-open");
  }


async function submitOrder(e) {
  e.preventDefault();

  const formElement = e.currentTarget;

  if (!db) {
    notify("Configura Supabase para registrar pedidos reales. El catálogo está en modo demostración.", true);
    return;
  }

  if (!cart.length) return;

  const form = Object.fromEntries(new FormData(formElement).entries());
  const items = cart.map(x => ({
    product_id: x.id,
    quantity: x.quantity,
    options: x.options || (x.weighted ? {sale_unit:"kg"} : {})
  }));

  const btn = $("#submit-order");
  btn.disabled = true;
  btn.textContent = "Registrando…";

  try {
    const { data, error } = await db.rpc("create_public_order", {
      p_customer_name: form.customer_name,
      p_phone: form.phone,
      p_address: form.address,
      p_delivery_date: form.delivery_date,
      p_seller: form.seller || null,
      p_payment_method: form.payment_method,
      p_notes: (form.notes || "").trim(),
      p_items: items
    });

    if (error) throw error;

    cart = [];
    renderCart();

    formElement.reset();

    closeModal("checkout-modal");
    hideCart();
    showOrderSuccess(data);

  } catch (err) {
    console.error(err);
    notify(err.message || "No se pudo registrar el pedido.", true);

  } finally {
    btn.disabled = false;
    btn.textContent = "Registrar pedido";
  }
}


  async function login(e) {
    e.preventDefault();
    if(!db){notify("Primero configura las credenciales de Supabase.",true);return;}
    const form=e.currentTarget;
    const button=form.querySelector('button[type="submit"]');
    const f=Object.fromEntries(new FormData(form).entries());
    button.disabled=true;button.textContent="Ingresando…";
    const {error}=await db.auth.signInWithPassword({email:f.email,password:f.password});
    if(error){notify("No fue posible iniciar sesión. Verifica tus datos.",true);button.disabled=false;button.textContent="Ingresar al panel";return;}
    await loadStaff();
    button.disabled=false;button.textContent="Ingresar al panel";
  }
  async function loadStaff() {
    const {data:{user}}=await db.auth.getUser(); currentUser=user;
    if(!user){showStore();return;}
    const {data:prof,error}=await db.from("profiles").select("id,full_name,role").eq("id",user.id).single();
    if(error||!prof||!["admin","delivery"].includes(prof.role)){
      await db.auth.signOut();showStore();notify("Tu usuario no tiene un rol habilitado en Hangari.",true);return;
    }
    profile=prof;$("#storefront").classList.add("hidden");$(".site-header").classList.add("hidden");$(".site-footer").classList.add("hidden");$("#staff-app").classList.remove("hidden");
    closeModal("login-modal");
    $("#staff-role-label").textContent=prof.role==="admin"?"Administrador":"Domiciliario";
    $("#dashboard-title").textContent=prof.role==="admin"?"Gestión de pedidos":"Mis entregas";
    $("#orders-tabs").classList.toggle("hidden",prof.role!=="admin");
    orderRouteFilter="Todas"; orderDateFilter="all";
    $("#team-management").classList.toggle("hidden",prof.role!=="admin");
    $("#admin-navigation").classList.toggle("hidden",prof.role!=="admin");
    $("#orders-view").classList.remove("hidden");$("#statistics-view").classList.add("hidden");$("#inventory-view").classList.add("hidden");$("#sellers-view").classList.add("hidden");
    document.querySelectorAll("[data-staff-view]").forEach(b=>b.classList.toggle("active",b.dataset.staffView==="orders"));
    if(prof.role==="admin"){await loadDeliveryTeam();await loadSellers();await loadInventory();}
    await loadOrders();
    if(staffRealtimeChannel)db.removeChannel(staffRealtimeChannel);
    staffRealtimeChannel=db.channel("hangari-staff-live")
      .on("postgres_changes",{event:"*",schema:"public",table:"orders"},()=>loadOrders())
      .on("postgres_changes",{event:"INSERT",schema:"public",table:"order_items"},()=>loadOrders())
      .on("postgres_changes",{event:"*",schema:"public",table:"inventory_items"},()=>{if(profile?.role==="admin")loadInventory();})
      .on("postgres_changes",{event:"*",schema:"public",table:"inventory_movements"},()=>{if(profile?.role==="admin")loadInventory();})
      .on("postgres_changes",{event:"*",schema:"public",table:"sellers"},()=>loadSellers())
      .subscribe();
  }
  function showStore(){
    if(staffRealtimeChannel&&db){db.removeChannel(staffRealtimeChannel);staffRealtimeChannel=null;}
    $("#staff-app").classList.add("hidden");$("#storefront").classList.remove("hidden");
    $(".site-header").classList.remove("hidden");$(".site-footer").classList.remove("hidden");
    currentUser=null;profile=null;orders=[];orderFilter="Todos";orderRouteFilter="Todas";orderDateFilter="all";loadSellers();
  }
  async function loadOrders() {
    if(!db||!profile)return;
    $("#orders-list").innerHTML='<div class="loading">Actualizando pedidos…</div>';
    let q=db.from("orders").select("*,delivery_profile:profiles!orders_delivery_user_id_fkey(full_name),order_items(id,product_id,quantity,unit_price,line_total,product_name,options,product:products(category,unit)),order_payments(id,amount,method,recorded_at)").order("created_at",{ascending:false});
    if(profile.role==="delivery")q=q.eq("delivery_user_id",currentUser.id);
    const {data,error}=await q;
    if(error){console.error(error);$("#orders-list").innerHTML='<p class="empty-state">No fue posible consultar los pedidos.</p>';return;}
    orders=data||[]; renderDashboard();if(profile.role==="admin"&&!$("#inventory-view").classList.contains("hidden"))renderInventory();if(profile.role==="admin"&&!$("#sellers-view").classList.contains("hidden"))renderSellerAnalytics();
  }
  function renderOrderDates() {
    let panel=$("#order-date-filters");
    if(!panel){
      panel=document.createElement("section");
      panel.id="order-date-filters";
      panel.className="route-filters hidden";
      panel.setAttribute("aria-label","Filtrar pedidos por fecha de entrega");
      $(".route-filters").before(panel);
      panel.addEventListener("click",e=>{
        const b=e.target.closest("[data-order-date]");
        if(!b)return;
        orderDateFilter=b.dataset.orderDate;
        renderDashboard();
        panel.querySelector('[aria-pressed="true"]')?.focus();
      });
    }
    panel.classList.toggle("hidden",profile.role!=="admin");
    if(profile.role!=="admin")return orders;
    const counts=new Map();
    orders.forEach(o=>{if(o.delivery_date)counts.set(o.delivery_date,(counts.get(o.delivery_date)||0)+1);});
    if(orderDateFilter!=="all"&&!counts.has(orderDateFilter))orderDateFilter="all";
    const dates=[["all",orders.length],...Array.from(counts.entries()).sort((a,b)=>a[0].localeCompare(b[0]))];
    panel.innerHTML='<div class="route-filters-heading"><div><span class="route-filters-eyebrow">Organización de pedidos</span><h2>Pedidos por fecha de entrega</h2></div><p>Selecciona una fecha para consultar los pedidos programados.</p></div><div class="route-filter-buttons" role="group" aria-label="Seleccionar fecha de entrega">'+dates.map(([date,count])=>'<button type="button" class="route-filter-btn '+(date===orderDateFilter?'active':'')+'" data-order-date="'+esc(date)+'" aria-pressed="'+String(date===orderDateFilter)+'"><span aria-hidden="true">▦</span> '+esc(date==="all"?"Todas las fechas":new Date(date+"T12:00:00").toLocaleDateString("es-CO",{day:"numeric",month:"long",year:"numeric"}))+' <span class="route-filter-count">'+count+'</span></button>').join("")+'</div>';
    return orderDateFilter==="all"?orders:orders.filter(o=>o.delivery_date===orderDateFilter);
  }
  function renderDailyFinancialSummary(datePool) {
    if(profile?.role!=="admin"){
      $("#daily-financial-summary")?.remove();
      return;
    }
    const datePanel=$("#order-date-filters");
    if(!datePanel)return;
    let panel=$("#daily-financial-summary");
    if(!panel){
      panel=document.createElement("section");
      panel.id="daily-financial-summary";
      panel.className="daily-financial-summary";
      panel.setAttribute("aria-label","Resumen financiero diario");
      datePanel.insertAdjacentElement("afterend",panel);
    }
    if(orderDateFilter==="all"){
      panel.innerHTML='<div class="daily-financial-empty"><span class="daily-financial-eyebrow">Resumen financiero diario</span><h2>Selecciona una fecha de entrega</h2><p>Elige un día en “Pedidos por fecha de entrega” para consultar ventas, recaudos y saldos pendientes.</p></div>';
      return;
    }
    const dayOrders=datePool.filter(o=>o.status!=="Cancelado");
    const total=dayOrders.reduce((sum,o)=>sum+Number(o.total||0),0);
    const collected=dayOrders.reduce((sum,o)=>sum+paidAmount(o),0);
    const outstanding=dayOrders.reduce((sum,o)=>sum+balanceDue(o),0);
    const toConfirm=dayOrders.filter(o=>o.status==="Pendiente");
    const confirmed=dayOrders.filter(o=>o.status!=="Pendiente");
    const confirmationValue=toConfirm.reduce((sum,o)=>sum+Number(o.total||0),0);
    const confirmedValue=confirmed.reduce((sum,o)=>sum+Number(o.total||0),0);
    const dateLabel=new Date(orderDateFilter+"T12:00:00").toLocaleDateString("es-CO",{weekday:"long",day:"numeric",month:"long",year:"numeric"});
    const fullyPaid=dayOrders.filter(o=>balanceDue(o)===0&&Number(o.total||0)>0).length;
    const withBalance=dayOrders.filter(o=>balanceDue(o)>0).length;
    panel.innerHTML=`
      <div class="daily-financial-heading">
        <div><span class="daily-financial-eyebrow">Resumen financiero diario</span><h2>${esc(dateLabel)}</h2><p>Indicadores de los pedidos programados para esta fecha de entrega.</p></div>
        <span class="daily-financial-order-count">${dayOrders.length} ${dayOrders.length===1?"pedido":"pedidos"}</span>
      </div>
      <div class="daily-financial-cards">
        <article class="daily-financial-card daily-financial-card-total"><span>Ventas totales</span><strong>${money(total)}</strong><small>Valor de todos los pedidos no cancelados</small></article>
        <article class="daily-financial-card daily-financial-card-collected"><span>Dinero recaudado</span><strong>${money(collected)}</strong><small>Pagos efectivamente registrados</small></article>
        <article class="daily-financial-card daily-financial-card-pending"><span>Saldo pendiente</span><strong>${money(outstanding)}</strong><small>Valor aún no recaudado</small></article>
      </div>
      <div class="daily-financial-breakdown">
        <div class="daily-financial-breakdown-item"><span>Por confirmar</span><strong>${money(confirmationValue)}</strong><small>${toConfirm.length} ${toConfirm.length===1?"pedido":"pedidos"} pendientes de confirmación</small></div>
        <div class="daily-financial-breakdown-item"><span>Confirmados o en gestión</span><strong>${money(confirmedValue)}</strong><small>${confirmed.length} ${confirmed.length===1?"pedido":"pedidos"} confirmados, en proceso o entregados</small></div>
      </div>
      <div class="daily-financial-foot"><span>${fullyPaid} pedidos pagados</span><span>${withBalance} con saldo pendiente</span><span>Los abonos parciales se suman al recaudo.</span></div>`;
  }
  function dailyProductUnit(item) {
    const explicit=String(item.options?.sale_unit||"").toLowerCase();
    if(explicit==="kg")return "kg";
    const catalogUnit=String(item.product?.unit||"").toLowerCase();
    if(catalogUnit.includes("kg"))return "kg";
    if(catalogUnit.includes("combo"))return "combos";
    if(catalogUnit.includes("plato"))return "platos";
    if(catalogUnit.includes("unidad"))return "unidades";
    if(item.product_name==="Pollo relleno")return "unidades";
    return "unidades";
  }
  function renderDailyProductSales(datePool) {
    if(profile?.role!=="admin"){
      $("#daily-product-sales")?.remove();
      return;
    }
    const financialPanel=$("#daily-financial-summary");
    if(!financialPanel)return;
    let panel=$("#daily-product-sales");
    if(!panel){
      panel=document.createElement("section");
      panel.id="daily-product-sales";
      panel.className="daily-product-sales";
      panel.setAttribute("aria-label","Detalle diario de productos vendidos");
      financialPanel.insertAdjacentElement("afterend",panel);
    }
    if(orderDateFilter==="all"){
      panel.innerHTML='<div class="daily-product-empty"><span class="daily-product-eyebrow">Producción y ventas</span><h2>Detalle de productos vendidos</h2><p>Selecciona una fecha de entrega para conocer los productos solicitados, las cantidades, los pedidos asociados y el valor vendido.</p></div>';
      return;
    }
    const dayOrders=datePool.filter(o=>o.status!=="Cancelado");
    const grouped=new Map();
    dayOrders.forEach(order=>{
      (order.order_items||[]).forEach(item=>{
        const name=String(item.product_name||"Producto").trim();
        const unit=dailyProductUnit(item);
        const key=name+"|"+unit;
        if(!grouped.has(key))grouped.set(key,{name,unit,quantity:0,amount:0,orderIds:new Set()});
        const row=grouped.get(key);
        row.quantity+=Number(item.quantity||0);
        row.amount+=Number(item.line_total??Number(item.quantity||0)*Number(item.unit_price||0));
        row.orderIds.add(order.id);
      });
    });
    const rows=Array.from(grouped.values()).sort((a,b)=>b.quantity-a.quantity||a.name.localeCompare(b.name,"es"));
    const totalQuantity=rows.reduce((sum,row)=>sum+row.quantity,0);
    const totalValue=rows.reduce((sum,row)=>sum+row.amount,0);
    const totalLines=rows.reduce((sum,row)=>sum+row.orderIds.size,0);
    const dateLabel=new Date(orderDateFilter+"T12:00:00").toLocaleDateString("es-CO",{weekday:"long",day:"numeric",month:"long",year:"numeric"});
    panel.innerHTML=`
      <div class="daily-product-heading">
        <div><span class="daily-product-eyebrow">Producción y ventas</span><h2>Productos vendidos · ${esc(dateLabel)}</h2><p>Incluye todos los pedidos no cancelados, incluso los pendientes de confirmación.</p></div>
        <span class="daily-product-order-count">${dayOrders.length} ${dayOrders.length===1?"pedido":"pedidos"}</span>
      </div>
      <div class="daily-product-table-wrap">
        <table class="daily-product-table">
          <thead><tr><th>Producto</th><th>Cantidad vendida</th><th>Pedidos</th><th>Valor vendido</th></tr></thead>
          <tbody>${rows.length?rows.map(row=>`<tr><td><strong>${esc(row.name)}</strong></td><td><b>${kg(row.quantity)} ${esc(row.unit)}</b></td><td>${row.orderIds.size}</td><td><strong>${money(row.amount)}</strong></td></tr>`).join(""):'<tr><td colspan="4" class="daily-product-no-data">No hay productos registrados para esta fecha.</td></tr>'}</tbody>
          ${rows.length?`<tfoot><tr><td>Total del día</td><td>${kg(totalQuantity)} <small>cantidades acumuladas*</small></td><td>${totalLines} <small>asociaciones producto-pedido</small></td><td>${money(totalValue)}</td></tr></tfoot>`:""}
        </table>
      </div>
      <p class="daily-product-note">Las cantidades se agrupan por producto y unidad de venta para no mezclar kilogramos con unidades, platos o combos. El valor corresponde a las líneas de producto de los pedidos, no al dinero efectivamente recaudado.</p>`;
  }

  function renderDashboard() {
    const datePool=renderOrderDates();
    renderDailyFinancialSummary(datePool);
    renderDailyProductSales(datePool);
    const pending=datePool.filter(o=>o.status==="Pendiente").length;
    const active=datePool.filter(o=>!["Entregado","Cancelado"].includes(o.status)).length;
    const delivered=datePool.filter(o=>o.status==="Entregado").length;
    $("#stats-grid").innerHTML=`<div class="stat-card"><small>${profile.role==="admin"?"Pedidos pendientes":"Pedidos por gestionar"}</small><strong>${profile.role==="admin"?pending:active}</strong></div><div class="stat-card"><small>En proceso</small><strong>${datePool.filter(o=>["Confirmado","En preparación","Asignado","En camino"].includes(o.status)).length}</strong></div><div class="stat-card"><small>Entregados</small><strong>${delivered}</strong></div>`;
    if(profile.role==="admin"&&!$("#statistics-view").classList.contains("hidden"))renderStatistics();
    const statusPool=orderFilter==="Todos"?datePool:datePool.filter(o=>o.status===orderFilter);
    const shown=statusPool.filter(o=>orderRouteFilter==="Todas"||(orderRouteFilter==="Sin ruta"?!o.delivery_route:o.delivery_route===orderRouteFilter));
    const routeCounts={Todas:statusPool.length,Mañana:0,Tarde:0,Extra:0,"Sin ruta":0};
    statusPool.forEach(o=>{const route=o.delivery_route||"Sin ruta";if(Object.prototype.hasOwnProperty.call(routeCounts,route))routeCounts[route]++;});
    document.querySelectorAll("[data-route-count]").forEach(node=>{node.textContent=String(routeCounts[node.dataset.routeCount]||0);});
    document.querySelectorAll("[data-route-filter]").forEach(button=>{
      const active=button.dataset.routeFilter===orderRouteFilter;
      button.classList.toggle("active",active);
      button.setAttribute("aria-pressed",String(active));
    });
    $("#orders-list").innerHTML=shown.length?shown.map(orderCard).join(""):'<div class="empty-panel"><span>✧</span><h3>No hay pedidos en esta vista</h3><p>Cuando se registren pedidos, aparecerán aquí.</p></div>';
    document.querySelectorAll("[data-order-action]").forEach(b=>b.addEventListener("click",()=>updateOrder(b.dataset.id,b.dataset.orderAction)));
    document.querySelectorAll("[data-assign-order]").forEach(b=>b.addEventListener("click",()=>{const orderId=b.getAttribute("data-assign-order");if(!orderId||orderId==="undefined"){notify("No se pudo identificar el pedido. Actualiza el panel e inténtalo de nuevo.",true);console.error("ID de pedido ausente en botón de asignación",b);return;}assignDelivery(orderId);}));
    document.querySelectorAll("[data-payment]").forEach(b=>b.addEventListener("click",()=>confirmPayment(b.dataset.id)));
    document.querySelectorAll("[data-edit-seller]").forEach(b=>b.addEventListener("click",()=>openSellerChange(b.dataset.editSeller)));
    document.querySelectorAll("[data-pending-collection]").forEach(b=>b.addEventListener("click",()=>markPendingCollection(b.dataset.pendingCollection)));
    document.querySelectorAll("[data-cancel-order]").forEach(b=>b.addEventListener("click",()=>cancelOrder(b.dataset.cancelOrder)));
    document.querySelectorAll("[data-delete-order]").forEach(b=>b.addEventListener("click",()=>deleteOrderPermanently(b.dataset.deleteOrder)));
    document.querySelectorAll("[data-edit-order]").forEach(b=>b.addEventListener("click",()=>editConfirmedOrder(b.dataset.editOrder)));
    document.querySelectorAll("[data-edit-history]").forEach(b=>b.addEventListener("click",()=>showEditHistory(b.dataset.editHistory)));
  }
  const paidAmount=o=>Number(o.paid_amount??(o.payment_status==="Pagado"?o.total:0))||0;
  const balanceDue=o=>Math.max(0,Number(o.total||0)-paidAmount(o));
  const creditAmount=o=>Math.max(0,paidAmount(o)-Number(o.total||0));
  const paymentEntries=o=>Array.isArray(o.order_payments)?o.order_payments:[];
  const orderPayLabel=o=>creditAmount(o)>0?"Saldo a favor":balanceDue(o)===0?"Pagado":paidAmount(o)>0?"Abono parcial":o.collection_pending?"Por cobrar · transferencia":o.payment_status==="Reembolsado"?"Reembolsado":"Pendiente";
  function canDeleteOrder(o){
    return profile?.role==="admin" && !!o && ["Cancelado","Entregado"].includes(o.status);
  }
  function orderCard(o) {
    const items=(o.order_items||[]).map(i=>`${i.options?.sale_unit==="kg"?kg(i.quantity)+" kg":kg(i.quantity)+" ×"} ${esc(i.product_name)}${i.options&&Object.keys(i.options).length?`<br><small class="order-item-options">${esc(optionsSummary(i.options))}</small>`:""}`).join("<br>");
    const admin=profile.role==="admin";
    const deliveryName=o.delivery_profile?.full_name || (o.delivery_user_id ? "Nombre no disponible" : "");
    let actions="";
    if(admin) {
      actions=`<div class="order-actions">
        ${o.status==="Pendiente"?`<button class="btn btn-primary btn-small" data-order-action="Confirmado" data-id="${o.id}">Confirmar pedido</button>`:""}
        ${o.status!=="Cancelado"?`<button class="btn btn-outline btn-small" data-payment="yes" data-id="${o.id}">${paidAmount(o)>0?"Gestionar pagos / saldo":"Registrar pago recibido"}</button>`:""}
         <button class="btn btn-outline btn-small" data-edit-seller="${o.id}">Cambiar vendedor</button>
        ${o.status==="Confirmado"?`<button type="button" class="btn btn-primary btn-small" data-edit-order="${esc(o.id)}">Editar pedido</button>`:""}
        ${Number(o.edit_version)>0?`<button type="button" class="btn btn-outline btn-small" data-edit-history="${esc(o.id)}">Historial de cambios</button>`:""}
        ${o.status!=="Cancelado"?`<button class="btn btn-outline btn-small" data-assign-order="${o.id}">${o.delivery_user_id?"Cambiar domiciliario / ruta":"Asignar domiciliario y ruta"}</button>`:""}
        ${o.status==="Confirmado"?`<button class="btn btn-outline btn-small" data-order-action="En preparación" data-id="${o.id}">En preparación</button>`:""}
        ${o.status==="En preparación"?`<button class="btn btn-outline btn-small" data-order-action="Asignado" data-id="${o.id}">Marcar asignado</button>`:""}
        ${!["Entregado","Cancelado"].includes(o.status)&&paidAmount(o)===0&&o.payment_status!=="Pagado"?`<button class="btn btn-small btn-danger" data-cancel-order="${o.id}">Cancelar pedido</button>`:""}
        ${canDeleteOrder(o)?`<button type="button" class="btn btn-small btn-danger" data-delete-order="${esc(o.id)}">Eliminar definitivamente</button>`:""}
      </div>`;
    } else {
      actions=`<div class="order-actions">${o.status==="Asignado"?`<button class="btn btn-primary btn-small" data-order-action="En camino" data-id="${o.id}">Iniciar entrega</button>`:""}${o.status==="En camino"?`<button class="btn btn-primary btn-small" data-order-action="Entregado" data-id="${o.id}">Marcar entregado</button>`:""}${["Asignado","En camino","Entregado"].includes(o.status)&&o.payment_status!=="Pagado"&&!o.collection_pending?`<button class="btn btn-small collection-due-button" data-pending-collection="${o.id}">Entregado · pendiente por cobrar</button>`:""}</div>`;
    }
    const paymentDetail=esc(orderPayLabel(o))+" · Recibido "+money(paidAmount(o))+(balanceDue(o)>0?" · Pendiente "+money(balanceDue(o)):creditAmount(o)>0?" · A favor "+money(creditAmount(o)):"");
    const routeLabel=o.delivery_route||"Sin ruta";
    const routeStyle=o.delivery_route==="Mañana"?"morning":o.delivery_route==="Tarde"?"afternoon":o.delivery_route==="Extra"?"extra":"unassigned";
    const routeSymbol=o.delivery_route==="Mañana"?"☀":o.delivery_route==="Tarde"?"◕":o.delivery_route==="Extra"?"✦":"◌";
    return `<article class="order-card"><div class="order-top"><div><span class="order-code">${esc(o.order_number)}</span><span class="status status-${slug(o.status)}">${esc(o.status)}</span><span class="order-route-badge route-${routeStyle}">${routeSymbol} ${esc(routeLabel)}</span>${o.collection_pending&&o.payment_status!=="Pagado"?'<span class="order-collection-badge">Por cobrar</span>':""}</div><strong>${money(o.total)}</strong></div>
      <div class="order-details"><div><small>CLIENTE</small><strong>${esc(o.customer_name)}</strong><span>${esc(o.phone)}</span></div><div><small>ENTREGA</small><strong>${formatDate(o.delivery_date)}</strong><span>${esc(o.address)}</span></div><div><small>PAGO</small><strong>${paymentDetail}</strong><span>Cliente indicó: ${esc(o.payment_method)} · Vendedor: ${esc(o.seller||"Hangari")}</span></div></div>
      ${deliveryName?`<div class="assigned-delivery"><span class="assigned-delivery-icon">♧</span><div><small>DOMICILIARIO ASIGNADO</small><strong>${esc(deliveryName)}</strong></div></div>`:""}
      <div class="order-products"><small>PRODUCTOS</small><p>${items||"Sin detalle"}</p></div>
      ${o.notes?`<div class="order-customer-notes"><small>OBSERVACIONES DEL PEDIDO</small><p>${esc(o.notes)}</p></div>`:""}${o.status==="Cancelado"?`<div class="order-cancel-note"><strong>Pedido cancelado</strong>${o.cancellation_reason?`<p>${esc(o.cancellation_reason)}</p>`:""}</div>`:""}${actions}</article>`;
  }
  function dateInBogota(value){if(!value)return "";return new Intl.DateTimeFormat("en-CA",{timeZone:"America/Bogota",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(value));}
  function localToday(){return new Intl.DateTimeFormat("en-CA",{timeZone:"America/Bogota",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());}
  function getStatsRange(){
    const today=localToday();
    if(statsPeriod==="today")return {from:today,to:today};
    if(statsPeriod==="7days"){const d=new Date(today+"T12:00:00-05:00");d.setDate(d.getDate()-6);return {from:dateInBogota(d),to:today};}
    if(statsPeriod==="month")return {from:today.slice(0,7)+"-01",to:today};
    if(statsPeriod==="custom")return {from:$("#stats-from").value||"0000-01-01",to:$("#stats-to").value||"9999-12-31"};
    return {from:"0000-01-01",to:"9999-12-31"};
  }

  function getSellerRange(){
    const today=localToday();
    if(sellerStatsPeriod==="today")return {from:today,to:today};
    if(sellerStatsPeriod==="7days"){
      const day=new Date(today+"T12:00:00-05:00");
      day.setDate(day.getDate()-6);
      return {from:dateInBogota(day),to:today};
    }
    if(sellerStatsPeriod==="month")return {from:today.slice(0,7)+"-01",to:today};
    return {from:"0000-01-01",to:"9999-12-31"};
  }

  function sellerOrderDetail(o,isOpen){
    const items=Array.isArray(o.order_items)?o.order_items:[];
    const productsHtml=items.length?items.map(item=>{
      const quantity=kg(item.quantity)+" "+(item.options?.sale_unit==="kg"?"kg":Number(item.quantity)===1?"unidad":"unidades");
      const options=optionsSummary(item.options);
      return '<li class="seller-order-item"><div><strong>'+esc(item.product_name||"Producto")+'</strong><small>'+esc(quantity)+'</small>'+(options?'<small class="seller-order-options">'+esc(options)+'</small>':'')+'</div><b>'+money(item.line_total)+'</b></li>';
    }).join(""):'<li class="empty-state compact">Sin productos asociados a este pedido.</li>';
    const payment=paidAmount(o)>0?([...new Set(paymentEntries(o).filter(p=>Number(p.amount)>0).map(p=>p.method||"Sin clasificar"))].join(" / ")||"Consultar recaudos"):o.collection_pending?"Transferencia · por cobrar":(o.payment_method||"Por definir");
    const paymentLabel=paidAmount(o)>0?"Medios de pago registrados":o.collection_pending?"Medio de recaudo":"Medio indicado por el cliente";
    const badge=orderPayLabel(o);
    return '<details class="seller-order-detail" data-seller-order-id="'+esc(o.id)+'"'+(isOpen?' open':'')+'>'+
      '<summary class="seller-order-row"><div><strong>'+esc(o.order_number)+'</strong><small>'+esc(dateInBogota(o.created_at))+' · '+esc(o.customer_name)+'</small></div><span class="'+(o.payment_status==="Pagado"?"seller-paid":"seller-pending")+'">'+esc(badge)+'</span><b>'+money(o.total)+'</b><span class="seller-order-chevron" aria-hidden="true">⌄</span></summary>'+
      '<div class="seller-order-purchase"><div class="seller-order-detail-title">Detalle de la compra</div>'+
      '<div class="seller-order-meta"><span>Entrega: <strong>'+esc(formatDate(o.delivery_date))+'</strong></span><span>Estado: <strong>'+esc(o.status||"Por definir")+'</strong></span></div>'+
      '<ul class="seller-order-items">'+productsHtml+'</ul>'+
      '<div class="seller-order-total"><span>Total del pedido</span><strong>'+money(o.total)+'</strong></div>'+
      '<div class="seller-order-payment"><small>'+esc(paymentLabel)+':</small> <strong>'+esc(payment)+'</strong></div><div class="seller-order-payment">Recaudado: <strong>'+money(paidAmount(o))+'</strong> · Pendiente: <strong>'+money(balanceDue(o))+'</strong>'+(creditAmount(o)>0?' · A favor: <strong>'+money(creditAmount(o))+'</strong>':'')+'</div>'+
      (o.notes?'<div class="seller-order-notes"><small>Observaciones</small><p>'+esc(o.notes)+'</p></div>':'')+
      '</div></details>';
  }

  function renderSellerAnalytics(){
    if(profile?.role!=="admin")return;
    const target=$("#sellers-analytics");if(!target)return;
    const openSellerCards=new Set(Array.from(target.querySelectorAll("details[data-seller-card-key][open]"),el=>el.dataset.sellerCardKey));
    const openSellerOrders=new Set(Array.from(target.querySelectorAll("details[data-seller-order-id][open]"),el=>el.dataset.sellerOrderId));
    const range=getSellerRange();
    const rows=sellers.map(x=>({
      name:x.name,active:x.active,is_system:x.is_system,
      count:0,sales:0,collected:0,pending:0,due:0,cash:0,bank:0,other:0,unclassified:0,products:{},orders:[]
    }));
    const byName=new Map(rows.map(x=>[x.name.toLocaleLowerCase("es-CO"),x]));
    const ensure=(name)=>{
      const normalized=String(name||"Hangari").trim()||"Hangari",key=normalized.toLocaleLowerCase("es-CO");
      if(!byName.has(key)){
        const item={name:normalized,active:false,is_system:false,historical:true,count:0,sales:0,collected:0,pending:0,due:0,cash:0,bank:0,other:0,unclassified:0,products:{},orders:[]};
        byName.set(key,item);rows.push(item);
      }
      return byName.get(key);
    };
    orders.forEach(o=>{
      if(o.status==="Cancelado")return;
      const when=dateInBogota(o.created_at);
      if(when<range.from||when>range.to)return;
      const entry=ensure(o.seller);
      const amount=Number(o.total||0);
      entry.count+=1;
      entry.sales+=amount;
      entry.collected+=paidAmount(o);
      entry.pending+=balanceDue(o);
      entry.credit=(entry.credit||0)+creditAmount(o);
      if(o.collection_pending)entry.due+=balanceDue(o);
      paymentEntries(o).forEach(p=>{
        const amount=Number(p.amount||0),method=p.method;
        if(method==="Efectivo")entry.cash+=amount;
        else if(["Transferencia","Datáfono"].includes(method))entry.bank+=amount;
        else if(method==="Otro")entry.other+=amount;
        else entry.unclassified+=amount;
      });
      entry.orders.push(o);
      (o.order_items||[]).forEach(item=>{
        const name=item.product_name||"Producto",unit=item.options?.sale_unit==="kg"?"kg":"uds.";
        const key=name+"|"+unit;
        if(!entry.products[key])entry.products[key]={name,unit,quantity:0,amount:0};
        entry.products[key].quantity+=Number(item.quantity||0);
        entry.products[key].amount+=Number(item.line_total??Number(item.quantity||0)*Number(item.unit_price||0));
      });
    });
    rows.sort((a,b)=>b.count-a.count||b.sales-a.sales||
      (a.is_system?-1:b.is_system?1:a.name.localeCompare(b.name,"es")));
    const totalOrders=rows.reduce((n,x)=>n+x.count,0);
    const totalSales=rows.reduce((n,x)=>n+x.sales,0);
    const totalCollected=rows.reduce((n,x)=>n+x.collected,0);
    const totalDue=rows.reduce((n,x)=>n+x.due,0);
    const totalCash=rows.reduce((n,x)=>n+x.cash,0);
    const totalBank=rows.reduce((n,x)=>n+x.bank,0);
    const totalOther=rows.reduce((n,x)=>n+x.other,0);
    const totalUnclassified=rows.reduce((n,x)=>n+x.unclassified,0);
    const totalPending=rows.reduce((n,x)=>n+x.pending,0);
    const totalWaiting=Math.max(0,totalPending-totalDue);
    const countActive=rows.filter(x=>x.active&&!x.is_system).length;
    const metrics={
      orders:{label:"Pedidos",value:x=>x.count,format:n=>kg(n),short:n=>String(n)},
      sales:{label:"Ventas registradas",value:x=>x.sales,format:n=>money(n),short:n=>"$"+new Intl.NumberFormat("es-CO",{notation:"compact",maximumFractionDigits:1}).format(n)},
      collected:{label:"Recaudo confirmado",value:x=>x.collected,format:n=>money(n),short:n=>"$"+new Intl.NumberFormat("es-CO",{notation:"compact",maximumFractionDigits:1}).format(n)}
    };
    const current=metrics[sellerChartMetric]||metrics.orders;
    const width=Math.max(660,rows.length*136+95);
    const max=Math.max(1,...rows.map(current.value));
    const baseline=230;
    const bars=rows.map((x,i)=>{
      const value=current.value(x),height=value/max*168;
      const left=74+i*136;
      const barWidth=62;
      const label=x.name.length>16?x.name.slice(0,14)+"…":x.name;
      return '<g><title>'+esc(x.name)+' · '+esc(current.label)+': '+esc(current.format(value))+'</title>'+
        '<rect x="'+left+'" y="'+(baseline-height)+'" width="'+barWidth+'" height="'+height+'" rx="9" fill="url(#sellerBarGradient)" />'+
        '<text x="'+(left+barWidth/2)+'" y="'+Math.max(23,baseline-height-10)+'" text-anchor="middle" class="seller-graph-number">'+esc(current.short(value))+'</text>'+
        '<text x="'+(left+barWidth/2)+'" y="251" text-anchor="middle" class="seller-graph-name">'+esc(label)+'</text></g>';
    }).join("");
    const chart=totalOrders?
      '<div class="seller-chart-scroll"><svg width="'+width+'" height="281" viewBox="0 0 '+width+' 281" role="img" aria-label="'+esc(current.label)+' por vendedor">'+
        '<defs><linearGradient id="sellerBarGradient" x1="0" y1="1" x2="0" y2="0"><stop offset="0%" stop-color="#84652e"/><stop offset="48%" stop-color="#c8a365"/><stop offset="100%" stop-color="#ead39d"/></linearGradient></defs>'+
        '<line x1="52" y1="'+baseline+'" x2="'+(width-14)+'" y2="'+baseline+'" stroke="#ded5c5" stroke-width="1.5"/>'+bars+'</svg></div>':
      '<div class="seller-graph-empty"><span>✦</span><strong>Aún no hay ventas registradas</strong><p>Los gráficos aparecerán cuando lleguen los primeros pedidos.</p></div>';
    const cards=rows.map(x=>{
      const goods=Object.values(x.products).sort((a,b)=>b.amount-a.amount);
      const goodsHtml=goods.length?goods.map(p=>
        '<div class="seller-product-row"><div><strong>'+esc(p.name)+'</strong><small>'+kg(p.quantity)+' '+esc(p.unit)+'</small></div><b>'+money(p.amount)+'</b></div>').join(""):
        '<p class="empty-state compact">Todavía no hay productos vendidos por este vendedor.</p>';
      const sellerKey=x.name.toLocaleLowerCase("es-CO");
      const orderHtml=x.orders.length?x.orders.map(o=>sellerOrderDetail(o,openSellerOrders.has(String(o.id)))).join(""):
        '<p class="empty-state compact">Sin pedidos en este periodo.</p>';
      return '<details class="seller-sales-card" data-seller-card-key="'+esc(sellerKey)+'"'+(openSellerCards.has(sellerKey)?' open':'')+'><summary><div class="seller-sales-name"><span class="seller-sales-avatar">'+esc(x.name.charAt(0).toUpperCase())+'</span><div><strong>'+esc(x.name)+'</strong><small>'+(x.is_system?'Venta directa · Hangari':x.active?'Vendedor activo':x.historical?'Vendedor histórico':'Vendedor inactivo')+'</small></div></div><div class="seller-sales-mini"><span><b>'+x.count+'</b> pedidos</span><span><b>'+money(x.sales)+'</b> vendidos</span><span><b>'+money(x.collected)+'</b> recaudados</span></div><span class="seller-sales-arrow">⌄</span></summary>'+
        '<div class="seller-sales-details"><div class="seller-sales-detail-head"><span>Por cobrar después de entrega: <strong>'+money(x.due)+'</strong></span><span>Pendientes de pago en total: <strong>'+money(x.pending)+'</strong></span><span>'+goods.length+' referencias vendidas</span><span>Saldo a favor: <strong>'+money(x.credit||0)+'</strong></span></div>'+
        '<div class="seller-money-breakdown"><span>Efectivo confirmado <strong>'+money(x.cash)+'</strong></span><span>En cuentas (transferencia / datáfono) <strong>'+money(x.bank)+'</strong></span></div>'+
        '<div class="seller-sales-detail-grid"><section><h4>Productos vendidos</h4>'+goodsHtml+'</section><section><h4>Pedidos atribuidos</h4>'+orderHtml+'</section></div></div></details>';
    }).join("");
    target.innerHTML=
      '<div class="seller-kpi-grid">'+
      '<article class="seller-kpi seller-kpi-primary"><span>Pedidos registrados</span><strong>'+totalOrders+'</strong><small>Excluye cancelados</small></article>'+
      '<article class="seller-kpi"><span>Ventas registradas</span><strong>'+money(totalSales)+'</strong><button type="button" class="seller-analysis-link" data-seller-analysis>Ver análisis de dinero ↗</button></article>'+
      '<article class="seller-kpi"><span>Recaudo confirmado</span><strong>'+money(totalCollected)+'</strong><small>Solo pagos recibidos</small></article>'+
      '<article class="seller-kpi seller-kpi-due"><span>Por cobrar (entregados)</span><strong>'+money(totalDue)+'</strong><small>Compromisos de transferencia</small></article>'+
      '<article class="seller-kpi"><span>Vendedores activos</span><strong>'+countActive+'</strong><small>Sin contar Hangari</small></article></div>'+
      '<details id="seller-cash-analysis" class="seller-cash-analysis"'+(sellerAnalysisOpen?' open':'')+'><summary><span class="seller-analysis-head"><strong>¿Dónde está el dinero?</strong><small>Ver análisis por efectivo, cuentas bancarias y cuentas por cobrar</small></span><span class="seller-analysis-chevron">⌄</span></summary>'+
      '<div class="seller-cash-inner"><p class="seller-analysis-note">Cifras de pedidos no cancelados del periodo elegido. Efectivo y cuentas bancarias incluyen únicamente pagos confirmados. Transferencias y datáfono se agrupan como cuentas bancarias; otros pagos se muestran aparte.</p>'+
      '<div class="seller-cash-grid">'+
      '<div class="seller-cash-tile cash"><small>Efectivo confirmado</small><strong>'+money(totalCash)+'</strong></div>'+
      '<div class="seller-cash-tile bank"><small>Cuentas bancarias (transferencia / datáfono)</small><strong>'+money(totalBank)+'</strong></div>'+
      '<div class="seller-cash-tile due"><small>Por cobrar después de entrega</small><strong>'+money(totalDue)+'</strong></div>'+
      '<div class="seller-cash-tile waiting"><small>Pendiente de pago (sin entregar a crédito)</small><strong>'+money(totalWaiting)+'</strong></div>'+
      '</div>'+
      '<div class="seller-money-ledger"><div><span>Otros medios confirmados</span><b>'+money(totalOther)+'</b></div><div><span>Pagos confirmados sin medio clasificado</span><b>'+money(totalUnclassified)+'</b></div><div><span>Total efectivamente recaudado</span><b>'+money(totalCollected)+'</b></div></div>'+
      '<h4>Distribución por vendedor</h4><div class="seller-money-table-wrap"><table class="seller-money-table"><thead><tr><th>Vendedor</th><th>Efectivo</th><th>Cuentas bancarias</th><th>Por cobrar</th><th>Recaudado</th></tr></thead><tbody>'+rows.map(x=>'<tr><td>'+esc(x.name)+'</td><td>'+money(x.cash)+'</td><td>'+money(x.bank)+'</td><td>'+money(x.due)+'</td><td>'+money(x.collected)+'</td></tr>').join('')+'</tbody></table></div></div></details>'+
      '<section class="seller-chart-panel"><div class="seller-chart-heading"><div><h3>Rendimiento por vendedor</h3><p>Compara pedidos, ventas y recaudos reales.</p></div>'+
      '<div class="seller-chart-modes">'+Object.keys(metrics).map(key=>'<button class="'+(sellerChartMetric===key?'active':'')+'" type="button" data-seller-metric="'+key+'">'+esc(metrics[key].label)+'</button>').join("")+'</div></div>'+chart+'</section>'+
      '<div class="seller-results-heading"><div><h3>Detalle por vendedor</h3><p>Abre cada tarjeta para consultar productos, pedidos y recaudos.</p></div><strong>'+rows.length+' registros</strong></div>'+
      '<div class="seller-sales-list">'+cards+'</div>'+
      '<p class="seller-stats-footnote">Las ventas incluyen pedidos no cancelados creados en el periodo seleccionado. Por cobrar distingue entregas a crédito aún sin pagar. Los pagos confirmados se clasifican por su medio real registrado, no por la promesa de transferencia. La asignación comercial puede ser corregida por el administrador.</p>';
  }

  function renderStatistics(){
    if(profile?.role!=="admin")return;
    const range=getStatsRange();
    const periodOrders=orders.filter(o=>{const d=dateInBogota(o.created_at);return d>=range.from&&d<=range.to;});
    const activeOrders=periodOrders.filter(o=>o.status!=="Cancelado");
    const paidOrders=orders.filter(o=>o.status!=="Cancelado").flatMap(o=>paymentEntries(o).filter(p=>{const d=dateInBogota(p.recorded_at);return d>=range.from&&d<=range.to;}));
    const pendingOrders=activeOrders.filter(o=>balanceDue(o)>0);
    const sales=activeOrders.reduce((s,o)=>s+Number(o.total||0),0),collected=paidOrders.reduce((s,p)=>s+Number(p.amount||0),0),pendingAmount=pendingOrders.reduce((s,o)=>s+balanceDue(o),0),credit=activeOrders.reduce((s,o)=>s+creditAmount(o),0),average=activeOrders.length?sales/activeOrders.length:0;
    const methods=["Transferencia","Efectivo","Datáfono","Otro"];
    const paymentTotals=methods.map(method=>({method,total:paidOrders.filter(p=>p.method===method).reduce((s,p)=>s+Number(p.amount||0),0)}));
    const unclassified=paidOrders.filter(p=>!p.method).reduce((s,p)=>s+Number(p.amount||0),0);
    const paymentRows=paymentTotals.concat([{method:"Sin clasificar",total:unclassified}]).filter(x=>x.total!==0);
    const assigned=activeOrders.filter(o=>o.delivery_user_id),unassigned=activeOrders.filter(o=>!o.delivery_user_id);
    const driverMap={};assigned.forEach(o=>{const n=o.delivery_profile?.full_name||"Domiciliario sin nombre";driverMap[n]=(driverMap[n]||0)+1;});
    const drivers=Object.entries(driverMap).sort((x,y)=>y[1]-x[1]),maxPayment=Math.max(1,...paymentRows.map(x=>Math.abs(x.total))),maxDriver=Math.max(1,...drivers.map(x=>x[1]));
    const productMap={},categoryMap={},dayMap={};
    activeOrders.forEach(o=>{const day=dateInBogota(o.created_at);dayMap[day]=(dayMap[day]||0)+Number(o.total||0);(o.order_items||[]).forEach(i=>{const n=i.product_name||"Producto",cat=i.product?.category||"Otros",qty=Number(i.quantity||0),value=Number(i.line_total??(qty*Number(i.unit_price||0)));const unit=i.options?.sale_unit==="kg"?"kg":"uds.",key=n==="Pollo relleno"?n+" ("+unit+")":n;if(!productMap[key])productMap[key]={quantity:0,total:0,unit};productMap[key].quantity+=qty;productMap[key].total+=value;categoryMap[cat]=(categoryMap[cat]||0)+value;});});
    const topProducts=Object.entries(productMap).sort((x,y)=>y[1].quantity-x[1].quantity).slice(0,8),categories=["Proteínas","Ensaladas","Platos","Novenitas"];
    const categoryRows=categories.map(name=>({name,total:categoryMap[name]||0})).filter(x=>x.total>0),maxCategory=Math.max(1,...categoryRows.map(x=>x.total));
    const days=Object.entries(dayMap).sort((x,y)=>x[0].localeCompare(y[0])).slice(-10),maxDay=Math.max(1,...days.map(x=>x[1]));
    $("#statistics-content").innerHTML=`
      <div class="statistics-kpis"><article class="statistics-kpi featured"><span>Ventas registradas</span><strong>${money(sales)}</strong><small>${activeOrders.length} pedidos no cancelados</small></article><article class="statistics-kpi"><span>Dinero recaudado</span><strong>${money(collected)}</strong><small>${paidOrders.length+" movimientos de pago / devolución"}</small></article><article class="statistics-kpi"><span>Por recaudar</span><strong>${money(pendingAmount)}</strong><small>${pendingOrders.length} pedidos pendientes · A favor: ${money(credit)}</small></article><article class="statistics-kpi"><span>Promedio por pedido</span><strong>${money(average)}</strong><small>Ticket promedio del periodo</small></article></div>
      <div class="statistics-two-columns">
       <section class="statistics-panel"><div class="statistics-panel-heading"><div><h3>Ingresos por categoría</h3><p>Valor comercial de los productos solicitados</p></div><strong>${money(sales)}</strong></div>${categoryRows.length?categoryRows.map(x=>`<div class="stat-bar-row"><div class="stat-bar-label"><span>${esc(x.name)}</span><strong>${money(x.total)}</strong></div><div class="stat-bar-track"><span style="width:${Math.max(2,x.total/maxCategory*100)}%"></span></div></div>`).join(""):'<p class="empty-state compact">Aún no hay ventas en este periodo.</p>'}</section>
       <section class="statistics-panel"><div class="statistics-panel-heading"><div><h3>Recaudo por medio de pago</h3><p>Solo pagos marcados como recibidos</p></div><strong>${money(collected)}</strong></div>${paymentRows.length?paymentRows.map(x=>`<div class="stat-bar-row"><div class="stat-bar-label"><span>${esc(x.method)}</span><strong>${money(x.total)}</strong></div><div class="stat-bar-track"><span style="width:${Math.max(2,Math.abs(x.total)/maxPayment*100)}%"></span></div></div>`).join(""):'<p class="empty-state compact">Aún no hay pagos confirmados en este periodo.</p>'}${unclassified?'<p class="statistics-note">Hay pagos sin medio confirmado. Puedes clasificarlos desde Pedidos.</p>':""}</section>
      </div>
      <section class="statistics-panel products-statistics"><div class="statistics-panel-heading"><div><h3>Ventas por día</h3><p>Valor de los pedidos no cancelados</p></div><strong>${days.length} días</strong></div>${days.length?days.map(([day,total])=>`<div class="stat-bar-row"><div class="stat-bar-label"><span>${new Date(day+"T12:00:00").toLocaleDateString("es-CO",{day:"2-digit",month:"short"})}</span><strong>${money(total)}</strong></div><div class="stat-bar-track"><span style="width:${Math.max(2,total/maxDay*100)}%"></span></div></div>`).join(""):'<p class="empty-state compact">No hay ventas para graficar.</p>'}</section>
      <div class="statistics-two-columns">
       <section class="statistics-panel"><div class="statistics-panel-heading"><div><h3>Control de domicilios</h3><p>Pedidos del periodo seleccionado</p></div><strong>${assigned.length+unassigned.length}</strong></div><div class="delivery-summary"><div><span>Asignados</span><strong>${assigned.length}</strong></div><div><span>Sin asignar</span><strong>${unassigned.length}</strong></div></div>${drivers.length?'<h4>Pedidos por domiciliario</h4>'+drivers.map(([name,count])=>`<div class="stat-bar-row"><div class="stat-bar-label"><span>${esc(name)}</span><strong>${count} pedidos</strong></div><div class="stat-bar-track delivery-track"><span style="width:${Math.max(3,count/maxDriver*100)}%"></span></div></div>`).join(""):'<p class="empty-state compact">Todavía no hay domicilios asignados.</p>'}</section>
       <section class="statistics-panel"><div class="statistics-panel-heading"><div><h3>Productos más vendidos</h3><p>Unidades y valor generado</p></div><strong>${topProducts.length} productos</strong></div>${topProducts.length?'<div class="top-products-list">'+topProducts.map(([name,d],i)=>`<div class="top-product-row"><span class="top-product-rank">${i+1}</span><strong>${esc(name)}</strong><span>${kg(d.quantity)} ${d.unit}</span><b>${money(d.total)}</b></div>`).join("")+'</div>':'<p class="empty-state compact">Aún no hay productos vendidos en este periodo.</p>'}</section>
      </div><p class="statistics-footnote">Las ventas usan pedidos no cancelados y fecha de creación. El recaudo neto usa las fechas de cada abono y devolución. Los platos se registran por cantidad vendida, sin descontar ingredientes del inventario.</p>`;
  }
  async function loadInventory(){
    if(!db||profile?.role!=="admin")return;
    const target=$("#inventory-content");
    if(target)target.innerHTML='<div class="loading">Consultando inventario…</div>';
    let inventoryStage="consultando referencias";
    try{
      const itemsResult=await db.from("inventory_items").select("id,name,category,unit,initial_stock,current_stock,is_configured,updated_at").order("category").order("name");
      if(itemsResult.error)throw itemsResult.error;
      inventoryStage="consultando movimientos";
      const movementsResult=await db.from("inventory_movements").select("id,inventory_item_id,movement_type,quantity_delta,note,created_at,order_id").order("created_at",{ascending:true}).limit(2000);
      if(movementsResult.error)throw movementsResult.error;
      inventoryItems=itemsResult.data||[];inventoryMovements=movementsResult.data||[];
      inventoryStage="dibujando tablas y gráficos";
      renderInventory();
    }catch(error){
      console.error("Error cargando inventario Hangari:",inventoryStage,error,error?.stack);
      const detail=String(error?.message||error||"Error desconocido").slice(0,240);
      if(target)target.innerHTML='<div class="empty-state"><strong>No fue posible mostrar el inventario.</strong><p>Etapa: '+esc(inventoryStage)+'. Detalle: '+esc(detail)+'</p><button type="button" class="btn btn-outline" id="retry-inventory">Reintentar</button></div>';
      const retry=$("#retry-inventory");if(retry)retry.addEventListener("click",loadInventory);
    }
  }
  function renderInventory(){
    if(profile?.role!=="admin")return;
    const categories=["Proteínas","Pollo relleno","Ensaladas","Novenitas"],configured=inventoryItems.filter(x=>x.is_configured&&x.category!=="Guarniciones").length;
    const cards=categories.map(category=>{
      const rows=inventoryItems.filter(x=>category==="Pollo relleno"?x.name==="Pollo relleno":x.category===category&&x.name!=="Pollo relleno"),initial=rows.reduce((s,x)=>s+Number(x.initial_stock||0),0),current=rows.reduce((s,x)=>s+Number(x.current_stock||0),0),mixed=category==="Novenitas",active=selectedInventoryCategory===category;
      return `<button type="button" class="inventory-summary-card inventory-category-select ${active?"selected":""}" data-inventory-category="${esc(category)}" aria-pressed="${active}"><span>${esc(category)}</span><strong>${mixed?rows.filter(x=>x.is_configured&&Number(x.current_stock)>0).length:kg(current)} <small>${mixed?"referencias con stock":esc(rows[0]?.unit||"")}</small></strong><small>${mixed?rows.length+" referencias":"Inicial: "+kg(initial)+" · "+rows.length+" referencias"}</small><span class="inventory-card-hint">Ver análisis <span aria-hidden="true">→</span></span></button>`;
    }).join("");
    const plateTotals=Object.fromEntries(["Plato 1","Plato 2","Plato 3"].map(name=>[name,orders.filter(o=>o.status!=="Cancelado").reduce((sum,o)=>sum+(o.order_items||[]).filter(i=>i.product_name===name).reduce((n,i)=>n+Number(i.quantity),0),0)]));
    const plateTotal=Object.values(plateTotals).reduce((a,b)=>a+b,0);
    const groups=categories.map(category=>{const rows=inventoryItems.filter(x=>category==="Pollo relleno"?x.name==="Pollo relleno":x.category===category&&x.name!=="Pollo relleno");return `<section class="inventory-category"><div class="inventory-category-heading"><h3>${esc(category)}</h3><span>${rows.filter(x=>x.is_configured).length}/${rows.length} configurados</span></div><div class="inventory-table-wrap"><table class="inventory-table"><thead><tr><th>Producto</th><th>Unidad</th><th>Inventario inicial</th><th>Disponible</th><th>Actualizar existencia</th></tr></thead><tbody>${rows.map(item=>`<tr><td><strong>${esc(item.name)}</strong></td><td>${esc(item.unit)}</td><td>${item.is_configured?Number(item.initial_stock).toLocaleString("es-CO"):"—"}</td><td><strong class="${Number(item.current_stock)<=3?"inventory-low":""}">${item.is_configured?Number(item.current_stock).toLocaleString("es-CO"):"Sin registrar"}</strong></td><td><form class="inventory-update-form" data-inventory-form="${item.id}"><input name="quantity" type="number" min="0" step="${item.unit==="kg"?"0.01":"1"}" required value="${item.is_configured?Number(item.current_stock):""}" placeholder="Cantidad"><input name="note" type="text" maxlength="120" placeholder="Motivo (opcional)"><button class="btn btn-outline btn-small" type="submit">Guardar</button></form></td></tr>`).join("")}</tbody></table></div></section>`;}).join("");
    $("#inventory-content").innerHTML=`<div class="inventory-summary-grid">${cards}<article class="inventory-summary-card"><span>Platos preparados</span><strong>${plateTotal} platos vendidos</strong><small>Plato 1: ${plateTotals["Plato 1"]} · Plato 2: ${plateTotals["Plato 2"]} · Plato 3: ${plateTotals["Plato 3"]} · No se descuentan ingredientes</small></article></div><div class="inventory-progress-note">${configured} de ${inventoryItems.filter(x=>x.category!=="Guarniciones").length} referencias tienen inventario registrado. Proteínas y ensaladas se controlan en kg, excepto el pollo relleno, que se controla por unidades; Novenitas por unidades o combos. Los platos se contabilizan por cantidad vendida, sin descuento de ingredientes.</div><div id="inventory-analytics">${renderInventoryAnalytics(selectedInventoryCategory)}</div>${groups}`;
    $("#inventory-content").querySelectorAll("[data-inventory-form]").forEach(form=>form.addEventListener("submit",saveInventoryStock));
    $("#inventory-content").querySelectorAll("[data-inventory-category]").forEach(button=>button.addEventListener("click",()=>{selectedInventoryCategory=button.dataset.inventoryCategory;renderInventory();}));
  }
  function renderInventoryAnalytics(category){
    const rows=inventoryItems.filter(x=>category==="Pollo relleno"?x.name==="Pollo relleno":x.category===category&&x.name!=="Pollo relleno"),palette=["#b88b45","#557b65","#607da7","#bb765d","#8872a5","#6c9b9b","#c49c63","#87915b"];
    if(!rows.length)return '<p class="empty-state">No hay referencias para esta categoría.</p>';
    const metrics=rows.map(item=>{
      const movements=inventoryMovements.filter(m=>m.inventory_item_id===item.id&&!String(m.note||"").startsWith("HISTÓRICO EN PORCIONES")),reserved=movements.filter(m=>m.movement_type==="reserve").reduce((s,m)=>s+Math.abs(Number(m.quantity_delta)),0),released=movements.filter(m=>m.movement_type==="release").reduce((s,m)=>s+Math.abs(Number(m.quantity_delta)),0),sold=Math.max(0,reserved-released);
      return {...item,initial:Number(item.initial_stock||0),current:Number(item.current_stock||0),sold,reserved,released};
    });
    const max=Math.max(1,...metrics.map(x=>Math.max(x.initial,x.sold,x.current))),chartWidth=Math.max(720,metrics.length*150+95),barW=22;
    const bars=metrics.map((item,i)=>{
      const x=68+i*150,base=235,scale=155/max;
      const vals=[{key:"Inicial",value:item.initial,color:"#c5a36a"},{key:"Vendidas",value:item.sold,color:"#668b75"},{key:"Disponibles",value:item.current,color:"#617fa6"}];
      return vals.map((v,j)=>{const bh=v.value*scale,bx=x+j*27,by=base-bh;return `<rect x="${bx}" y="${by}" width="${barW}" height="${Math.max(1,bh)}" rx="5" fill="${v.color}"><title>${esc(item.name)} · ${v.key}: ${v.value} ${esc(item.unit)}</title></rect><text x="${bx+barW/2}" y="${Math.max(16,by-7)}" text-anchor="middle" class="chart-value">${kg(v.value)}</text>`;}).join("")+`<text x="${x+40}" y="258" text-anchor="middle" class="chart-label">${esc(item.name.length>18?item.name.slice(0,16)+"…":item.name)}</text>`;
    }).join("");
    const totalCurrent=metrics.reduce((s,x)=>s+x.current,0),totalInitial=metrics.reduce((s,x)=>s+x.initial,0),totalSold=metrics.reduce((s,x)=>s+x.sold,0);
    let offset=0;const slices=metrics.map((item,i)=>{const pct=totalCurrent?item.current/totalCurrent*100:0,from=offset;offset+=pct;return {item,pct,color:palette[i%palette.length],from,to:offset};});
    const pie=slices.map(s=>`${s.color} ${s.from}% ${s.to}%`).join(",");
    const dateMap={};const categoryIds=new Set(rows.map(x=>x.id));
    inventoryMovements.filter(m=>categoryIds.has(m.inventory_item_id)&&m.note!=="Registro o actualización de inventario inicial"&&!String(m.note||"").startsWith("HISTÓRICO EN PORCIONES")).forEach(m=>{const day=String(m.created_at).slice(0,10);dateMap[day]=(dateMap[day]||0)+Number(m.quantity_delta||0);});
    const dayRows=Object.entries(dateMap).sort((a,b)=>a[0].localeCompare(b[0]));
    let running=totalCurrent-dayRows.reduce((s,x)=>s+x[1],0);
    const points=[{day:"Inventario inicial",value:Math.max(0,running)}];
    dayRows.forEach(([day,delta])=>{running+=delta;points.push({day,value:Math.max(0,running)});});
    const series=points;
    const W=680,H=230,pad=36,maxLine=Math.max(1,...series.map(x=>x.value)),coords=series.map((p,i)=>({x:pad+(series.length===1?(W-pad*2)/2:i*(W-pad*2)/(series.length-1)),y:H-pad-(p.value/maxLine)*(H-pad*2),...p}));
    const line=coords.map((p,i)=>(i?"L":"M")+p.x.toFixed(1)+" "+p.y.toFixed(1)).join(" ");
    const area=line+` L ${coords[coords.length-1].x} ${H-pad} L ${coords[0].x} ${H-pad} Z`;
    const trendSvg=`<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Evolución de existencias de ${esc(category)}"><defs><linearGradient id="inventory-area-gradient" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stop-color="#688c78" stop-opacity=".42"/><stop offset="100%" stop-color="#688c78" stop-opacity=".02"/></linearGradient></defs><path d="${area}" fill="url(#inventory-area-gradient)"/><path d="${line}" fill="none" stroke="#557b65" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>${coords.map(p=>`<circle cx="${p.x}" cy="${p.y}" r="4" fill="#557b65"><title>${p.day}: ${kg(p.value)} ${esc(rows[0]?.unit||"unidades")} disponibles</title></circle>`).join("")}<text x="${pad}" y="18" class="chart-axis-label">${kg(maxLine)} ${esc(rows[0]?.unit||"unidades")}</text><text x="${pad}" y="${H-7}" class="chart-axis-label">${esc(series[0].day)}</text><text x="${W-pad}" y="${H-7}" text-anchor="end" class="chart-axis-label">${esc(series[series.length-1].day)}</text></svg>`;
    return `<section class="inventory-analytics-panel"><div class="inventory-analytics-heading"><div><p class="eyebrow">Análisis por referencia</p><h3>${esc(category)}</h3><p>Comparación de cantidades iniciales, ventas y existencias actuales</p></div><span class="inventory-live-label"><i></i> Datos en vivo</span></div>
      <div class="inventory-chart-kpis"><div><span>Inventario inicial</span><strong>${kg(totalInitial)}</strong></div><div><span>${rows[0]?.unit==="kg"?"Kilos vendidos netos":"Unidades vendidas netas"}</span><strong>${kg(totalSold)}</strong></div><div><span>Disponibles ahora</span><strong>${kg(totalCurrent)}</strong></div></div>
      <div class="inventory-charts-grid"><article class="inventory-chart-card inventory-chart-wide"><div class="inventory-chart-title"><h4>Inicial vs. vendidas vs. disponibles</h4><p>Comparativo por referencia · ${esc(rows[0]?.unit||"unidades")}</p></div><div class="inventory-chart-scroll"><svg width="${chartWidth}" height="285" viewBox="0 0 ${chartWidth} 285" role="img" aria-label="Gráfico de columnas por referencia"><line x1="48" y1="235" x2="${chartWidth-12}" y2="235" stroke="#e8e2d8"/>${bars}</svg></div><div class="inventory-chart-legend"><span><i style="background:#c5a36a"></i>Inicial</span><span><i style="background:#668b75"></i>Vendidas netas</span><span><i style="background:#617fa6"></i>Disponibles</span></div></article>
      <article class="inventory-chart-card"><div class="inventory-chart-title"><h4>Composición del stock</h4><p>Participación de cada referencia disponible</p></div><div class="inventory-donut-wrap"><div class="inventory-donut" style="background:${totalCurrent?"conic-gradient("+pie+")":"#eee"}"><div><strong>${totalCurrent.toLocaleString("es-CO")}</strong><small>disponibles</small></div></div></div><div class="inventory-pie-legend">${slices.map(s=>`<div><i style="background:${s.color}"></i><span>${esc(s.item.name)}</span><strong>${s.pct.toFixed(1)}%</strong></div>`).join("")}</div></article>
      <article class="inventory-chart-card inventory-chart-wide"><div class="inventory-chart-title"><h4>Evolución de existencias</h4><p>Saldo de inventario reconstruido a partir de los movimientos registrados</p></div><div class="inventory-trend-chart">${trendSvg}</div><p class="inventory-chart-footnote">${dayRows.length?dayRows.length+" fechas con movimientos registrados.":"Aún no hay ventas ni ajustes históricos posteriores al registro inicial."} Las líneas se actualizan al registrar pedidos, cancelaciones o ajustes.</p></article></div>
      <p class="inventory-chart-footnote">Las cantidades vendidas netas corresponden a reservas por pedidos menos devoluciones por cancelación. Los ajustes manuales no se cuentan como ventas.</p>
    </section>`;
  }
  async function saveInventoryStock(e){
    e.preventDefault();if(profile?.role!=="admin")return;
    const form=e.currentTarget,id=form.dataset.inventoryForm,item=inventoryItems.find(x=>x.id===id),data=new FormData(form),quantity=Number(data.get("quantity")),note=String(data.get("note")||"");
    if(!item||!Number.isFinite(quantity)||quantity<0){notify("Ingresa una cantidad válida.",true);return;}
    const button=form.querySelector("button");button.disabled=true;button.textContent="Guardando…";
    const delta=quantity-Number(item.current_stock||0);if(item.is_configured&&delta===0){notify("La existencia no cambió.");button.disabled=false;button.textContent="Guardar";return;}const result=!item.is_configured?await db.rpc("admin_set_inventory_stock",{p_item_id:id,p_quantity:quantity}):await db.rpc("admin_adjust_inventory",{p_item_id:id,p_delta:delta,p_note:note||"Ajuste de existencia física"});
    if(result.error){notify(result.error.message,true);button.disabled=false;button.textContent="Guardar";return;}
    notify("Inventario actualizado para "+item.name+".");await loadInventory();
  }
  function slug(s){return String(s||"").toLowerCase().replaceAll(" ","-").replaceAll("ó","o").replaceAll("á","a");}
  function formatDate(d){return d?new Date(d+"T12:00:00").toLocaleDateString("es-CO",{day:"2-digit",month:"short",year:"numeric"}):"Por definir";}
  async function updateOrder(id,status) {
    const {error}=await db.from("orders").update({status}).eq("id",id);
    if(error){notify(error.message,true);return;} notify("Estado del pedido actualizado.");await loadOrders();
  }

  async function markPendingCollection(id) {
    if(!db||profile?.role!=="delivery")return;
    const order=orders.find(x=>String(x.id)===String(id));
    if(!order||order.payment_status==="Pagado"||order.status==="Cancelado")return;
    const modal=document.createElement("div");
    modal.className="modal-backdrop";
    modal.innerHTML='<section class="modal team-modal" role="dialog" aria-modal="true" aria-label="Entrega pendiente de cobro">'+
      '<button class="icon-button modal-close" type="button" aria-label="Cerrar">×</button>'+
      '<p class="eyebrow">Entrega a crédito</p><h2>¿Entregado y pendiente por cobrar?</h2>'+
      '<p class="collection-modal-copy">Pedido <strong>'+esc(order.order_number)+'</strong> · Saldo pendiente '+money(balanceDue(order))+
      '. El cliente recibirá el producto y pagará después por <strong>transferencia</strong>. No se registrará como dinero recaudado hasta que el administrador confirme el pago.</p>'+
      '<div class="order-actions"><button type="button" class="btn btn-outline" data-dismiss>Volver</button>'+
      '<button type="button" class="btn btn-primary" data-confirm-credit>Confirmar entrega por cobrar</button></div></section>';
    document.body.appendChild(modal);
    const close=()=>modal.remove();
    modal.addEventListener("click",e=>{if(e.target===modal||e.target.closest(".modal-close")||e.target.closest("[data-dismiss]"))close();});
    modal.querySelector("[data-confirm-credit]").addEventListener("click",async e=>{
      const button=e.currentTarget;button.disabled=true;button.textContent="Registrando...";
      const {error}=await db.rpc("delivery_mark_pending_collection",{p_order_id:id});
      if(error){notify(error.message,true);button.disabled=false;button.textContent="Confirmar entrega por cobrar";return;}
      close();notify("Entrega registrada. El cobro por transferencia sigue pendiente.");
      await loadOrders();
    });
  }

  async function deleteOrderPermanently(id){
    if(!db||profile?.role!=="admin")return;
    const order=orders.find(x=>String(x.id)===String(id));
    if(!canDeleteOrder(order)){
      notify("Solo se pueden eliminar pedidos cancelados o entregados.",true);
      return;
    }
    const modal=document.createElement("div");
    modal.className="modal-backdrop";
    modal.innerHTML='<section class="modal team-modal" role="dialog" aria-modal="true" aria-label="Eliminar pedido definitivamente">'+
      '<button class="icon-button modal-close" type="button" aria-label="Cerrar">×</button>'+
      '<p class="eyebrow">Acción irreversible · Administrador</p><h2>¿Estás seguro de eliminar este pedido?</h2>'+
      '<p class="collection-modal-copy">Pedido <strong>'+esc(order.order_number)+'</strong> · '+esc(order.status)+' · '+money(order.total)+'. Se eliminarán definitivamente sus datos, productos y movimientos de inventario. Se restablecerá únicamente la cantidad aún descontada, sin duplicar devoluciones. La venta, el recaudo y las cuentas por cobrar asociados desaparecerán de los indicadores del vendedor y del panel general.</p>'+
      (paidAmount(order)>0||order.paid_at||order.confirmed_payment_method?'<p class="order-cancel-note"><strong>Advertencia: este pedido tiene un pago registrado.</strong> Eliminarlo no devuelve dinero ni revierte transferencias o efectivo reales. Usa esta opción solo para corregir un registro erróneo o después de gestionar la devolución correspondiente.</p>':'')+
      '<p class="collection-modal-copy"><strong>Esta acción no se puede deshacer desde Hangari.</strong> Confirma que los productos deben volver al inventario disponible.</p>'+
      '<form class="form-grid"><label class="span-2">Escribe el número del pedido para confirmar<input name="confirmation" type="text" autocomplete="off" spellcheck="false" required placeholder="'+esc(order.order_number)+'"></label>'+
      '<button type="button" class="btn btn-outline" data-dismiss>Volver</button>'+
      '<button type="submit" class="btn btn-danger" disabled>Eliminar definitivamente</button></form></section>';
    document.body.appendChild(modal);
    const form=modal.querySelector("form"),input=form.elements.confirmation,button=form.querySelector('[type="submit"]');
    let busy=false;
    const close=()=>{if(!busy)modal.remove();};
    const sync=()=>{button.disabled=busy||input.value.trim()!==order.order_number;};
    input.addEventListener("input",sync);
    modal.addEventListener("click",e=>{if(e.target===modal||e.target.closest(".modal-close")||e.target.closest("[data-dismiss]"))close();});
    modal.addEventListener("keydown",e=>{if(e.key==="Escape"&&!busy){e.preventDefault();close();}});
    form.addEventListener("submit",async e=>{
      e.preventDefault();
      if(busy||input.value.trim()!==order.order_number||profile?.role!=="admin")return;
      busy=true;sync();input.disabled=true;button.textContent="Eliminando…";
      try{
        const {error}=await db.rpc("admin_delete_order",{p_order_id:id,p_confirmation:input.value.trim(),p_expected_status:order.status,p_expected_payment_status:order.payment_status});
        if(error)throw error;
        modal.remove();
        notify("Pedido eliminado. Inventario y estadísticas actualizados.");
        await loadOrders();
        if(profile?.role==="admin")await loadInventory();
      }catch(error){
        notify(error?.message||"No se pudo eliminar el pedido. Actualiza el panel.",true);
      }finally{
        busy=false;input.disabled=false;button.textContent="Eliminar definitivamente";sync();
      }
    });
    input.focus();
  }

  async function cancelOrder(id) {
    if(!db||profile?.role!=="admin")return;
    const order=orders.find(x=>String(x.id)===String(id));
    if(!order||["Entregado","Cancelado"].includes(order.status)||order.payment_status==="Pagado"||paidAmount(order)>0){
      notify("No se puede cancelar automáticamente este pedido; revisa pagos y entregas.",true);return;
    }
    const modal=document.createElement("div");modal.className="modal-backdrop";
    modal.innerHTML='<section class="modal team-modal" role="dialog" aria-modal="true" aria-label="Cancelar pedido">'+
      '<button class="icon-button modal-close" type="button" aria-label="Cerrar">×</button>'+
      '<p class="eyebrow">Gestión de pedidos</p><h2>Cancelar pedido</h2>'+
      '<p class="collection-modal-copy">¿Confirmas cancelar el pedido <strong>'+esc(order.order_number)+'</strong>? Quedará en el historial como cancelado, dejará de contar como venta y se liberará el inventario reservado, cuando corresponda.</p>'+
      '<form class="form-grid"><label class="span-2">Motivo de cancelación (opcional)<textarea name="reason" maxlength="350" rows="3" placeholder="Ej. Cliente desistió del pedido"></textarea></label>'+
      '<button type="button" class="btn btn-outline" data-dismiss>No cancelar</button>'+
      '<button type="submit" class="btn btn-danger">Sí, cancelar pedido</button></form></section>';
    document.body.appendChild(modal);
    const close=()=>modal.remove();
    modal.addEventListener("click",e=>{if(e.target===modal||e.target.closest(".modal-close")||e.target.closest("[data-dismiss]"))close();});
    modal.querySelector("form").addEventListener("submit",async e=>{
      e.preventDefault();const button=e.currentTarget.querySelector('[type="submit"]');
      const reason=String(new FormData(e.currentTarget).get("reason")||"").trim();
      button.disabled=true;button.textContent="Cancelando...";
      const {error}=await db.rpc("admin_cancel_order",{p_order_id:id,p_reason:reason||null});
      if(error){notify(error.message,true);button.disabled=false;button.textContent="Sí, cancelar pedido";return;}
      close();notify("Pedido cancelado. Se conservó el historial.");
      await loadOrders();if(profile?.role==="admin")await loadInventory();
    });
  }

  async function editConfirmedOrder(id){
  if(profile?.role!=="admin"||!db)return;
  const order=orders.find(o=>String(o.id)===String(id));if(!order||order.status!=="Confirmado")return;
  const {data,error}=await db.from("products").select("id,name,category,price,base_weight_kg,active,unit").order("sort_order");
  if(error){notify(error.message,true);return;}
  const catalog=data||[],active=catalog.filter(p=>p.active),findProduct=id=>catalog.find(p=>String(p.id)===String(id));
  let seq=0,busy=false;
  let rows=(order.order_items||[]).map(i=>{
    const p=findProduct(i.product_id),legacy=i.product_name==="Pollo relleno"&&i.options?.sale_unit==="kg",quantity=Number(i.quantity)/(legacy?1.5:1);
    return {key:++seq,id:i.id,product_id:i.product_id,name:i.product_name,weighted:!legacy&&i.options?.sale_unit==="kg",quantity,originalQty:quantity,price:legacy?Math.round(Number(i.unit_price)*1.5):Number(i.unit_price),originalTotal:Number(i.line_total),options:legacy?{}:i.options||{},legacy,missing:!p};
  });
  if(rows.some(x=>x.missing||x.legacy&&!Number.isInteger(x.quantity))){notify("Hay productos históricos que requieren revisión manual antes de editar.",true);return;}
  const subtotal=x=>x.id&&x.quantity===x.originalQty?x.originalTotal:lineTotal({price:x.price,quantity:x.quantity,weighted:x.weighted});
  const valid=x=>Number.isFinite(x.quantity)&&x.quantity>0&&x.quantity<=100&&Number.isInteger(x.quantity/(x.weighted?.5:1));
  const modal=document.createElement("div");modal.className="modal-backdrop";
  modal.innerHTML=`<section class="modal order-editor-modal" role="dialog" aria-modal="true" aria-label="Editar pedido"><button class="icon-button modal-close" type="button" aria-label="Cerrar">×</button><p class="eyebrow">Gestión de pedidos · Confirmado</p><h2>Editar pedido</h2><p class="muted">${esc(order.order_number)} · ${esc(order.customer_name)} · ${esc(order.seller||"Hangari")}</p><div data-editor-lines></div><details class="editor-add"><summary>＋ Agregar otro producto</summary><form class="form-grid" data-add-form><label class="span-2">Producto<select name="product" required><option value="">Seleccionar del catálogo</option>${active.map(p=>`<option value="${esc(p.id)}">${esc(p.category)} · ${esc(p.name)} — ${money(unitPrice(p))}${isWeightProduct(p)?"/kg":"/unidad"}</option>`).join("")}</select></label><label>Cantidad<input name="quantity" type="number" required min="1" max="100" step="1" value="1"></label><div data-dish-fields class="span-2"></div><button type="submit" class="btn btn-outline btn-full span-2">Agregar producto</button></form></details><div data-editor-summary></div><p class="tiny-note">El inventario se validará al guardar. Los precios de las líneas originales se conservan; las nuevas usan el precio vigente. No se registran pagos automáticamente.</p><div class="order-actions"><button type="button" class="btn btn-outline" data-editor-close>Volver</button><button type="button" class="btn btn-primary" data-editor-save>Guardar cambios</button></div><p class="order-editor-error" role="alert" data-editor-error></p></section>`;
  document.body.appendChild(modal);
  const target=modal.querySelector("[data-editor-lines]"),summary=modal.querySelector("[data-editor-summary]"),save=modal.querySelector("[data-editor-save]"),err=modal.querySelector("[data-editor-error]"),form=modal.querySelector("[data-add-form]");
  const close=()=>{if(!busy)modal.remove();};
  const drawTotals=()=>{
    const total=rows.reduce((s,x)=>s+(valid(x)?subtotal(x):0),0),delta=total-Number(order.total),paid=paidAmount(order);
    summary.innerHTML=`<div class="editor-totals"><div><span>Total original</span><b>${money(order.total)}</b></div><div><span>Diferencia</span><b>${delta>0?"+":""}${money(delta)}</b></div><div><span>Nuevo total</span><strong>${money(total)}</strong></div><div><span>Dinero recibido</span><b>${money(paid)}</b></div><div><span>Saldo pendiente</span><b>${money(Math.max(total-paid,0))}</b></div>${paid>total?`<div><span>Saldo a favor del cliente</span><b>${money(paid-total)}</b></div>`:""}</div>`;
    save.disabled=busy||!rows.length||rows.length>40||rows.some(x=>!valid(x));return total;
  };
  const draw=()=>{
    target.innerHTML=rows.length?rows.map(x=>`<div class="editor-line" data-line="${x.key}"><div><strong>${esc(x.name)}</strong><small>${money(x.price)} / ${x.weighted?"kg":"unidad"}${x.legacy?" · Convertido de kg a unidades":""}</small>${optionsSummary(x.options)?`<small>${esc(optionsSummary(x.options))}</small>`:""}</div><div class="editor-qty"><button type="button" class="btn btn-outline btn-small" data-minus="${x.key}" aria-label="Reducir cantidad">−</button><input type="number" data-qty-input="${x.key}" aria-label="Cantidad de ${esc(x.name)}" value="${x.quantity}" min="${x.weighted?.5:1}" step="${x.weighted?.5:1}" max="100"><button type="button" class="btn btn-outline btn-small" data-plus="${x.key}" aria-label="Aumentar cantidad">＋</button><span>${x.weighted?"kg":"ud."}</span></div><b data-line-total="${x.key}">${money(subtotal(x))}</b><button type="button" class="btn btn-small btn-danger" data-remove="${x.key}" aria-label="Quitar ${esc(x.name)}">Quitar</button></div>`).join(""):'<p class="empty-state compact">Agrega al menos un producto para guardar.</p>';
    drawTotals();
  };
  target.addEventListener("click",e=>{
    if(busy)return;
    const btn=e.target.closest("button");if(!btn)return;
    const k=Number(btn.dataset.minus||btn.dataset.plus||btn.dataset.remove),x=rows.find(y=>y.key===k);if(!x)return;
    if(btn.dataset.remove){rows=rows.filter(y=>y.key!==k);}
    else{x.quantity=Math.max(x.weighted?.5:1,Math.min(100,(Number.isFinite(x.quantity)?x.quantity:0)+(btn.dataset.plus?1:-1)*(x.weighted?.5:1)));}
    err.textContent="";draw();
  });
  target.addEventListener("input",e=>{if(!e.target.matches("[data-qty-input]"))return;const x=rows.find(y=>y.key===Number(e.target.dataset.qtyInput));if(!x)return;x.quantity=e.target.valueAsNumber;target.querySelector('[data-line-total="'+x.key+'"]').textContent=valid(x)?money(subtotal(x)):"Cantidad inválida";drawTotals();});
  form.elements.product.addEventListener("change",()=>{
    const p=findProduct(form.elements.product.value),step=p&&isWeightProduct(p)?.5:1,qty=form.elements.quantity;qty.min=String(step);qty.step=String(step);qty.value=String(step);
    const rule=p&&dishRules[p.name],fields=form.querySelector("[data-dish-fields]");
    const opts=arr=>'<option value="">Selecciona</option>'+arr.map(n=>'<option value="'+esc(n)+'">'+esc(n)+'</option>').join("");
    fields.innerHTML=rule?Array.from({length:rule.count},(_,i)=>`<label>Proteína ${i+1}<select name="protein_${i}" required>${opts(rule.proteins)}</select></label>`).join("")+`<label>Ensalada<select name="salad" required>${opts(saladChoices)}</select></label><label>Guarnición<select name="garnish" required>${opts(garnishChoices)}</select></label>`:"";
  });
  form.addEventListener("submit",e=>{
    e.preventDefault();if(busy)return;const p=findProduct(form.elements.product.value);if(!p||!p.active)return;
    const q=Number(form.elements.quantity.value),weighted=isWeightProduct(p),rule=dishRules[p.name],options=rule?{proteinas:Array.from({length:rule.count},(_,i)=>form.elements["protein_"+i].value),ensalada:form.elements.salad.value,guarnicion:form.elements.garnish.value}:weighted?{sale_unit:"kg"}:{};
    const candidate={key:++seq,id:null,product_id:p.id,name:p.name,weighted,quantity:q,price:unitPrice(p),options};
    if(!valid(candidate)){err.textContent="Cantidad no válida.";return;}
    const match=rows.find(x=>String(x.product_id)===String(p.id)&&JSON.stringify(x.options)===JSON.stringify(options)&&x.price===candidate.price);
    if(match){if(match.quantity+q>100){err.textContent="Máximo 100 por línea.";return;}match.quantity+=q;}else{if(rows.length>=40){err.textContent="Máximo 40 líneas.";return;}rows.push(candidate);}
    err.textContent="";form.reset();form.querySelector("[data-dish-fields]").innerHTML="";draw();
  });
  modal.addEventListener("click",e=>{if(e.target===modal||e.target.closest(".modal-close,[data-editor-close]"))close();});
  modal.addEventListener("keydown",e=>{if(e.key==="Escape")close();});
  save.addEventListener("click",async()=>{
    if(busy||!rows.length||rows.some(x=>!valid(x)))return;
    const total=drawTotals();if(!window.confirm("¿Guardar los cambios del pedido "+order.order_number+"? Nuevo total: "+money(total)+". Se ajustará el inventario; no se registrarán pagos."))return;
    busy=true;save.disabled=true;save.textContent="Guardando…";err.textContent="";
    try{const {error}=await db.rpc("admin_edit_confirmed_order",{p_order_id:id,p_expected_version:Number(order.edit_version||0),p_expected_paid:paidAmount(order),p_items:rows.map(x=>({id:x.id,product_id:x.product_id,quantity:x.quantity,options:x.options}))});if(error)throw error;modal.remove();notify("Pedido actualizado. Inventario y saldos sincronizados.");await loadOrders();await loadInventory();}catch(e){err.textContent=e?.message||"No fue posible editar el pedido.";}finally{busy=false;save.textContent="Guardar cambios";drawTotals();}
  });
  draw();
}
  async function showEditHistory(id){
  if(profile?.role!=="admin")return;
  const {data,error}=await db.from("order_edit_history").select("edited_at,edited_by,old_total,new_total,old_items,new_items,editor:profiles!order_edit_history_edited_by_fkey(full_name)").eq("order_id",id).order("edited_at",{ascending:false});
  if(error){notify(error.message,true);return;}
  const lines=items=>(items||[]).map(i=>`<li>${esc(i.product_name)} · ${kg(i.quantity)} ${i.options?.sale_unit==="kg"?"kg":"ud."} · ${money(i.line_total)}${optionsSummary(i.options)?" · "+esc(optionsSummary(i.options)):""}</li>`).join("");
  const modal=document.createElement("div");modal.className="modal-backdrop";
  modal.innerHTML=`<section class="modal order-editor-modal" role="dialog" aria-modal="true" aria-label="Historial de modificaciones"><button type="button" class="icon-button modal-close" aria-label="Cerrar">×</button><p class="eyebrow">Auditoría comercial</p><h2>Historial de cambios</h2>${(data||[]).map(h=>`<details class="editor-history"><summary>${esc(new Date(h.edited_at).toLocaleString("es-CO"))} · ${money(h.old_total)} → ${money(h.new_total)}</summary><p>Administrador: ${esc(h.editor?.full_name||h.edited_by)}</p><strong>Antes</strong><ul>${lines(h.old_items)}</ul><strong>Después</strong><ul>${lines(h.new_items)}</ul></details>`).join("")||"<p>Sin modificaciones.</p>"}</section>`;
  document.body.appendChild(modal);modal.addEventListener("click",e=>{if(e.target===modal||e.target.closest(".modal-close"))modal.remove();});
}
  async function confirmPayment(id){
  if(profile?.role!=="admin"||!db)return;
  const order=orders.find(o=>String(o.id)===String(id));if(!order||order.status==="Cancelado")return;
  const entries=paymentEntries(order),paid=paidAmount(order),due=balanceDue(order),credit=creditAmount(order),methods=["Transferencia","Efectivo","Datáfono","Otro"],byMethod=Object.fromEntries(methods.map(m=>[m,entries.filter(p=>p.method===m).reduce((s,p)=>s+Number(p.amount),0)]));
  const modes=[...(due>0?[["receive","Registrar abono recibido"]]:[]),...(paid>0?[["refund","Registrar devolución realizada"]]:[]),...(entries.length===1&&paid>0?[["reclassify","Corregir medio de pago"]]:[])];
  if(!modes.length){notify("No hay saldo pendiente ni pagos para gestionar.");return;}
  const modal=document.createElement("div");modal.className="modal-backdrop payment-backdrop";
  modal.innerHTML=`<section class="modal payment-modal" role="dialog" aria-modal="true" aria-label="Gestionar pagos"><button class="icon-button modal-close" type="button" aria-label="Cerrar">×</button><p class="eyebrow">Control de recaudo</p><h2>Gestionar pagos y saldo</h2><p class="muted">${esc(order.order_number)}</p><div class="editor-totals"><div><span>Valor del pedido</span><b>${money(order.total)}</b></div><div><span>Recaudado</span><b>${money(paid)}</b></div><div><span>Pendiente</span><b>${money(due)}</b></div><div><span>A favor del cliente</span><b>${money(credit)}</b></div></div><form class="form-grid"><label class="span-2">Operación<select name="mode">${modes.map(([v,label])=>`<option value="${v}">${label}</option>`).join("")}</select></label><label class="span-2" data-payment-amount>Importe en pesos<input type="number" name="amount" min="0.01" step="0.01" required></label><label class="span-2">Medio de pago<select name="method" required></select></label><p class="tiny-note span-2" data-payment-help></p><button type="submit" class="btn btn-primary btn-full span-2">Registrar operación</button></form><p data-pay-error role="alert" class="order-editor-error"></p>${entries.length?`<details class="editor-history"><summary>Historial de pagos y devoluciones</summary>${[...entries].sort((a,b)=>String(b.recorded_at).localeCompare(String(a.recorded_at))).map(p=>`<div class="editor-payment-row"><span>${esc(new Date(p.recorded_at).toLocaleDateString("es-CO"))} · ${esc(p.method||"Sin clasificar")}</span><b>${money(p.amount)}</b></div>`).join("")}</details>`:""}</section>`;
  document.body.appendChild(modal);
  const form=modal.querySelector("form"),mode=form.elements.mode,amount=form.elements.amount,method=form.elements.method,button=form.querySelector("button"),errorEl=modal.querySelector("[data-pay-error]");let busy=false;
  const sync=()=>{
    const m=mode.value,choices=m==="refund"?methods.filter(x=>byMethod[x]>0):methods;
    method.innerHTML=choices.map(x=>`<option value="${esc(x)}">${esc(x)}${m==="refund"?" · "+money(byMethod[x]):""}</option>`).join("");
    if(m!=="refund"&&choices.includes(order.confirmed_payment_method))method.value=order.confirmed_payment_method;else if(order.collection_pending&&choices.includes("Transferencia"))method.value="Transferencia";
    amount.disabled=m==="reclassify";modal.querySelector("[data-payment-amount]").hidden=m==="reclassify";
    amount.max=String(m==="receive"?due:m==="refund"?byMethod[method.value]||0:0);
    amount.value=m==="receive"?String(due):m==="refund"?String(Math.min(credit||paid,byMethod[method.value]||0)):"";
    button.disabled=!choices.length;
    modal.querySelector("[data-payment-help]").textContent=m==="refund"?"Registra solo dinero que ya devolviste al cliente; no ejecuta transferencias.":m==="receive"?"Registra únicamente el dinero efectivamente recibido.":"Corrige la clasificación de un único pago, sin alterar su importe.";
  };
  mode.addEventListener("change",sync);method.addEventListener("change",()=>{if(mode.value==="refund"){amount.max=String(byMethod[method.value]||0);amount.value=String(Math.min(credit||paid,byMethod[method.value]||0));}});
  modal.addEventListener("click",e=>{if(!busy&&(e.target===modal||e.target.closest(".modal-close")))modal.remove();});
  form.addEventListener("submit",async e=>{
    e.preventDefault();if(busy)return;const m=mode.value,v=m==="reclassify"?0:Number(amount.value);
    if(m!=="reclassify"&&(!Number.isFinite(v)||v<=0||v>Number(amount.max)))return;
    if(!window.confirm("¿Confirmas registrar esta operación de pago?"))return;
    busy=true;button.disabled=true;button.textContent="Guardando…";errorEl.textContent="";
    try{const {error}=await db.rpc("admin_record_order_payment",{p_order_id:id,p_amount:v,p_method:method.value,p_expected_paid:paid,p_expected_total:Number(order.total),p_mode:m});if(error)throw error;modal.remove();notify("Operación de pago registrada.");await loadOrders();}catch(e){errorEl.textContent=e?.message||"No fue posible registrar la operación.";}finally{busy=false;button.disabled=false;button.textContent="Registrar operación";}
  });
  sync();
}
  async function assignDelivery(id) {
    if(!db||profile?.role!=="admin")return;
    const order=orders.find(o=>o.id===id);
    if(!order){notify("No se encontró el pedido. Actualiza la lista.",true);return;}
    if(order.status==="Cancelado"){notify("No se puede modificar la asignación de un pedido cancelado.",true);return;}
    const {data,error}=await db.from("profiles").select("id,full_name").eq("role","delivery").order("full_name");
    if(error||!data?.length){notify("No hay domiciliarios registrados. Crea primero un perfil en Gestión del equipo.",true);return;}
    const routes=["Mañana","Tarde","Extra"];
    const modal=document.createElement("div");
    modal.className="modal-backdrop";
    const people=data.map(person=>
      '<option value="'+esc(person.id)+'"'+(person.id===order.delivery_user_id?' selected':'')+'>'+esc(person.full_name)+'</option>'
    ).join("");
    const routeOptions=routes.map(route=>
      '<option value="'+route+'"'+(route===order.delivery_route?' selected':'')+'>'+
      (route==="Mañana"?"☀ Ruta mañana":route==="Tarde"?"◕ Ruta tarde":"✦ Ruta extra")+'</option>'
    ).join("");
    modal.innerHTML='<section class="modal team-modal route-assign-modal" role="dialog" aria-modal="true" aria-label="Asignar domiciliario y ruta">'+
      '<button class="icon-button modal-close" type="button" aria-label="Cerrar">×</button>'+
      '<p class="eyebrow">Logística Hangari</p><h2>'+(order.delivery_user_id?"Actualizar asignación":"Asignar domiciliario")+'</h2>'+
      '<p class="route-assign-caption">Pedido '+esc(order.order_number)+' · Elige un responsable y su jornada de reparto.</p>'+
      '<form class="form-grid">'+
      '<label class="span-2">Domiciliario responsable<select name="delivery_id" required><option value="">Elige un domiciliario</option>'+people+'</select></label>'+
      '<label class="span-2">Ruta de entrega<select name="delivery_route" required><option value="">Selecciona la ruta</option>'+routeOptions+'</select></label>'+
      '<p class="tiny-note span-2">La ruta se mostrará en el panel del domiciliario y permitirá filtrar los pedidos por Mañana, Tarde o Extra.</p>'+
      '<button class="btn btn-primary btn-full span-2" type="submit">Guardar asignación y ruta</button></form></section>';
    document.body.appendChild(modal);
    const close=()=>modal.remove();
    modal.addEventListener("click",e=>{if(e.target===modal||e.target.closest(".modal-close"))close();});
    modal.querySelector("form").addEventListener("submit",async e=>{
      e.preventDefault();
      const form=e.currentTarget,values=Object.fromEntries(new FormData(form).entries());
      const person=data.find(x=>x.id===values.delivery_id);
      if(!person||!routes.includes(values.delivery_route)){
        notify("Selecciona un domiciliario y una ruta válida.",true);return;
      }
      const submit=form.querySelector('button[type="submit"]');
      submit.disabled=true;submit.textContent="Guardando asignación...";
      const nextStatus=["En camino","Entregado"].includes(order.status)?order.status:"Asignado";
      const {data:updated,error:upError}=await db.from("orders")
        .update({delivery_user_id:person.id,delivery_route:values.delivery_route,status:nextStatus})
        .eq("id",id).select("id,delivery_route");
      if(upError||!updated?.length){
        notify(upError?.message||"No fue posible asignar la ruta. Verifica los permisos.",true);
        submit.disabled=false;submit.textContent="Guardar asignación y ruta";return;
      }
      close();notify("Pedido asignado a "+person.full_name+" · Ruta "+values.delivery_route+".");
      await loadOrders();
    });
  }

  async function loadDeliveryTeam() {
    if(!db||profile?.role!=="admin")return;
    const list=$("#delivery-team-list");
    list.innerHTML='<div class="loading">Consultando equipo…</div>';
    const {data,error}=await db.functions.invoke("manage-delivery-team",{body:{action:"list"}});
    if(error||data?.error){list.innerHTML='<p class="empty-state">No fue posible cargar los domiciliarios.</p>';return;}
    const team=data.team||[];
    list.innerHTML=team.length?team.map(person=>'<article class="team-member"><div><strong>'+esc(person.full_name)+'</strong><span>'+esc(person.email||"Sin correo")+'</span></div><span class="team-status '+(person.active?"active":"pending")+'">'+(person.active?"Acceso habilitado":"Revisar cuenta")+'</span></article>').join(""):'<p class="empty-state">Aún no hay domiciliarios registrados.</p>';
  }

  async function createDeliveryProfile(e) {
    e.preventDefault();if(profile?.role!=="admin")return;
    const form=e.currentTarget,button=form.querySelector('button[type="submit"]');
    const values=Object.fromEntries(new FormData(form).entries());
    button.disabled=true;button.textContent="Creando perfil…";
    const {data,error}=await db.functions.invoke("manage-delivery-team",{body:{action:"create",full_name:values.full_name,email:values.email,password:values.password}});
    button.disabled=false;button.textContent="Crear domiciliario";
    let errorMessage=data?.error;
    if(error){
      try{const payload=await error.context?.json();errorMessage=payload?.error||error.message;}catch{errorMessage=error.message;}
    }
    if(error||data?.error){notify(errorMessage||"No se pudo crear el perfil.",true);return;}
    form.reset();notify(data.message||"Cuenta de domiciliario creada.");await loadDeliveryTeam();
  }

  // UI events
  $("#download-catalog-pdf").addEventListener("click", function () { generateCatalogPdf("download"); });
  const sharePdfButton = $("#share-catalog-pdf");
  if (sharePdfButton && typeof navigator.share === "function" && typeof navigator.canShare === "function" && typeof File === "function") {
    try {
      const sample = new File([""], "catalogo.pdf", {type:"application/pdf"});
      if (navigator.canShare({files:[sample]})) sharePdfButton.hidden = false;
    } catch (_) { /* Compartir archivos no es compatible con este navegador. */ }
  }
  if (sharePdfButton) sharePdfButton.addEventListener("click", function () { generateCatalogPdf("share"); });
  $("#category-tabs").addEventListener("click",e=>{const b=e.target.closest("[data-category]");if(!b)return;document.querySelectorAll("[data-category]").forEach(x=>x.classList.toggle("active",x===b));renderProducts(b.dataset.category);});
  $("#cart-open").addEventListener("click",showCart);$("#banner-cart").addEventListener("click",showCart);
  $("#cart-close").addEventListener("click",hideCart);$("#cart-overlay").addEventListener("click",hideCart);
  $("#checkout-open").addEventListener("click",()=>{hideCart();openModal("checkout-modal");$("#checkout-total").textContent=money(total());loadSellers();});
  $("#checkout-form").addEventListener("submit",submitOrder);
  $("#success-back-to-store").addEventListener("click",closeOrderSuccess);
  $("#order-success").addEventListener("click",e=>{if(e.target===$("#order-success"))closeOrderSuccess();});
  $("#staff-login-open").addEventListener("click",()=>openModal("login-modal"));$("#login-form").addEventListener("submit",login);$("#delivery-team-form").addEventListener("submit",createDeliveryProfile);$("#refresh-team").addEventListener("click",loadDeliveryTeam);
  document.querySelectorAll("[data-close]").forEach(b=>b.addEventListener("click",()=>closeModal(b.dataset.close)));
  document.querySelectorAll(".modal-backdrop").forEach(m=>m.addEventListener("click",e=>{if(e.target===m)m.classList.add("hidden");}));
  $("#logout-button").addEventListener("click",async()=>{if(db)await db.auth.signOut();showStore();notify("Sesión cerrada.");});
  $("#back-to-store").addEventListener("click",e=>{e.preventDefault();showStore();});
  $("#refresh-orders").addEventListener("click",loadOrders);
  $("#refresh-inventory").addEventListener("click",loadInventory);
  $("#refresh-sellers").addEventListener("click",async()=>{await loadSellers();await loadOrders();});
  $("#seller-create-form").addEventListener("submit",createSeller);
  $("#seller-admin-list").addEventListener("click",e=>{const b=e.target.closest("[data-seller-toggle]");if(b)toggleSeller(b.dataset.sellerToggle);});
  $("#seller-change-form").addEventListener("submit",changeOrderSeller);
  $("#seller-period").addEventListener("change",e=>{sellerStatsPeriod=e.target.value;renderSellerAnalytics();});
  $("#sellers-analytics").addEventListener("click",e=>{
    const b=e.target.closest("[data-seller-metric]");
    if(b){sellerChartMetric=b.dataset.sellerMetric;renderSellerAnalytics();return;}
    const trigger=e.target.closest("[data-seller-analysis]");
    if(trigger){
      const panel=$("#seller-cash-analysis");
      if(panel){panel.open=!panel.open;sellerAnalysisOpen=panel.open;if(panel.open)panel.scrollIntoView({behavior:"smooth",block:"start"});}
    }
  });
  $("#sellers-analytics").addEventListener("toggle",e=>{
    if(e.target.id==="seller-cash-analysis")sellerAnalysisOpen=e.target.open;
  },true);

  $("#route-filter-buttons").addEventListener("click",e=>{
    const b=e.target.closest("[data-route-filter]");
    if(!b)return;
    const allowed=["Todas","Mañana","Tarde","Extra","Sin ruta"];
    if(!allowed.includes(b.dataset.routeFilter))return;
    orderRouteFilter=b.dataset.routeFilter;
    renderDashboard();
  });
  $("#orders-tabs").addEventListener("click",e=>{const b=e.target.closest("[data-filter]");if(!b)return;orderFilter=b.dataset.filter;document.querySelectorAll("[data-filter]").forEach(x=>x.classList.toggle("active",x===b));renderDashboard();});
  $("#admin-navigation").addEventListener("click",e=>{const b=e.target.closest("[data-staff-view]");if(!b||profile?.role!=="admin")return;const view=b.dataset.staffView;$("#orders-view").classList.toggle("hidden",view!=="orders");$("#statistics-view").classList.toggle("hidden",view!=="statistics");$("#inventory-view").classList.toggle("hidden",view!=="inventory");$("#sellers-view").classList.toggle("hidden",view!=="sellers");document.querySelectorAll("[data-staff-view]").forEach(x=>x.classList.toggle("active",x===b));$("#dashboard-title").textContent=view==="statistics"?"Estadísticas y ventas":view==="inventory"?"Control de inventario":view==="sellers"?"Gestión de vendedores":"Gestión de pedidos";$("#refresh-orders").classList.toggle("hidden",view!=="orders");if(view==="statistics")renderStatistics();if(view==="inventory")loadInventory();if(view==="sellers"){loadSellers();renderSellerAnalytics();}});
  $("#stats-period").addEventListener("change",e=>{statsPeriod=e.target.value;$("#stats-custom-dates").classList.toggle("hidden",statsPeriod!=="custom");renderStatistics();});
  ["stats-from","stats-to"].forEach(id=>$("#"+id).addEventListener("change",renderStatistics));
  $("#year").textContent=new Date().getFullYear();
  const minDate=new Date();minDate.setMinutes(minDate.getMinutes()-minDate.getTimezoneOffset());$("#checkout-form [name=delivery_date]").min=minDate.toISOString().slice(0,10);
  renderCart();loadProducts();loadSellers();
  if(db)db.auth.getSession().then(({data})=>{if(data.session)loadStaff();});
})();