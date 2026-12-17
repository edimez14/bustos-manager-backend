// Runs against the local demo only. Never commit test changes or dispatch webhooks.
const assert = require("node:assert/strict");
const { PrismaClient } = require("@prisma/client");
const { SiteNavigationService } = require("../dist/settings/site-navigation.service");
const { DraftEditorService } = require("../dist/content/draft-editor.service");
const { CatalogService } = require("../dist/content/catalog.service");
const { PublicationService } = require("../dist/publication/publication.service");
assert.equal(process.env.BUSTOS_BILINGUAL,"1");
assert.ok(["localhost","127.0.0.1"].includes(new URL(process.env.BUSTOS_DATABASE_URL).hostname));
const db = new PrismaClient();
const rollback = new Error("rollback");
async function verify(tx) {
  const demo = { $transaction: fn => fn(tx) };
  const actor = (await tx.user.findUniqueOrThrow({where:{email:"admin@bustos.test"}})).id;
  const posts = new CatalogService(demo);
  const drafts = new DraftEditorService(demo);
  const publish = new PublicationService(demo);
  const config = new SiteNavigationService(demo);
  const article = await posts.create("ARTICLE","es","Protección de marcas",actor);
  const read = contentId => tx.draft.findUniqueOrThrow({where:{contentId}});
  const first = await read(article.id);
  const body = text => ({type:"doc",content:[{type:"paragraph",content:[{type:"text",text}]}]});
  await drafts.saveArticle(article.id,first.lockVersion,null,{title:"Protección de marcas",imageLayout:"left",imagePosition:"35% 64%",document:body("Nuestra firma protege tus ideas.")},actor,true);
  const translated = await read(first.metadata.localePeer.id);
  assert.match(translated.blocks[1].data.document.content[0].content[0].text,/protects your ideas/i);
  assert.equal(translated.blocks[0].data.imageLayout,"left");
  assert.equal(translated.blocks[0].data.imagePosition,"35% 64%");
  await drafts.saveArticle(translated.contentId,translated.lockVersion,null,{title:translated.title,document:body("Our team protects your ideas.")},actor,true);
  const spanish = await read(article.id);
  assert.match(spanish.blocks[1].data.document.content[0].content[0].text,/equipo protege/i);
  await publish.publish({id:article.id,path:"/recursos/verificacion-temporal-local",actorId:actor,lockVersion:spanish.lockVersion,baseRevisionId:null});
  assert.equal(await tx.route.count({where:{path:{endsWith:"/verificacion-temporal-local"}}}),2);
  console.log("Artículo, encuadre, traducción ES → EN → ES y publicación vinculada correctos.");
  const settings = await tx.content.findFirstOrThrow({where:{kind:"SITE_SETTINGS",locale:"es",archivedAt:null},include:{draft:true}});
  const saved = await config.saveGlobalParts("es",settings.draft.lockVersion,{articleTemplate:{asideTitle:"Nuestra firma protege tus ideas.",showSource:false},footerConfig:{brandDescription:"Nuestra firma protege tus ideas."}},actor,true);
  const other=await read((await read(settings.id)).metadata.localePeer.id);
  assert.equal(other.blocks[0].data.articleTemplate.showSource,false);
  assert.match(other.blocks[0].data.footerConfig.brandDescription,/protects your ideas/i);
  await publish.publish({...saved,path:"",settings:true,actorId:actor});
  console.log("Plantilla y pie en ambos idiomas correctos.");
  const home = await tx.content.findFirstOrThrow({where:{routes:{some:{path:"/"}}},include:{draft:true}});
  const hero=home.draft.blocks[0];
  await drafts.edit(home.id,hero.id,home.draft.lockVersion,home.draft.baseRevisionId,{...hero.data,heading:"Nuestra firma protege tus ideas."},hero.variant,[],actor,true);
  const paired=await read((await read(home.id)).metadata.localePeer.id);
  assert.match(paired.blocks[0].data.heading,/protects your ideas/i);
  console.log("Portada vinculada correctamente.");
  throw rollback;
}
db.$transaction(verify,{timeout:120000}).catch(error=>{
  if (error!==rollback) { console.error(error.message.slice(0,450));process.exitCode=1; }
  else console.log("Transacción de prueba revertida.");
}).finally(()=>db.$disconnect());
