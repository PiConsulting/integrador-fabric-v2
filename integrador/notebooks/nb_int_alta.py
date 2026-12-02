# CELL
# nb_int_alta quedó reemplazada por la app del integrador (app_int_integrador).
# Las tablas, conexiones, horarios y la habilitación en PROD se administran desde la app.
raise RuntimeError(
    "nb_int_alta está retirada: usá la app app_int_integrador en 00_Monitoring/Integrador "
    "para dar de alta conexiones, tablas y horarios."
)
